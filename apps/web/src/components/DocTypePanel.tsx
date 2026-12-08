import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Alert, Button, Spin, Tabs, Tag } from '@arco-design/web-react';
import type { IDockviewPanelProps } from 'dockview-react';
import { useWorkbench } from '../WorkbenchContext';
import type { MetadataRegistry } from '../registries';
import type {
  AuditEntry,
  AvailableAction,
  DocumentRecord,
  DocumentState,
  FieldMetadata,
  ListResult,
  RegisteredDocType,
  ValidationError,
  ValidationResponse,
} from '../types';
import {
  ChildTableEditor,
  childRowsToPayload,
  createSampleChildRow,
  type ChildRowValues,
} from './ChildTableEditor';
import { LinkInput } from './LinkInput';

export interface DocTypePanelParams {
  app: string;
  name: string;
}

type FormFieldValue = string | boolean | ChildRowValues[];
type FormValues = Record<string, FormFieldValue>;

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `ovf-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildInitialValues(doc: RegisteredDocType): FormValues {
  const values: FormValues = {};
  for (const field of doc.fields) {
    if (field.field_type === 'table') {
      values[field.name] = [];
    } else if (field.field_type === 'boolean') {
      values[field.name] = typeof field.default === 'boolean' ? field.default : false;
    } else if (field.default !== undefined && field.default !== null) {
      values[field.name] = String(field.default);
    } else {
      values[field.name] = '';
    }
  }
  return values;
}

function recordToFormValues(
  doc: RegisteredDocType,
  record: DocumentRecord,
  metadata: MetadataRegistry
): FormValues {
  const values = buildInitialValues(doc);
  for (const field of doc.fields) {
    const raw = record.data[field.name];
    if (field.field_type === 'table') {
      const childDoc = field.child_doctype
        ? metadata.resolveLinkTarget(doc.app, field.child_doctype)
        : undefined;
      if (Array.isArray(raw) && childDoc) {
        values[field.name] = raw.map((item) => {
          const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
          const row: ChildRowValues = {};
          for (const col of childDoc.fields) {
            const cell = obj[col.name];
            if (col.field_type === 'boolean') {
              row[col.name] = typeof cell === 'boolean' ? cell : false;
            } else if (cell !== undefined && cell !== null) {
              row[col.name] = String(cell);
            } else {
              row[col.name] = '';
            }
          }
          return row;
        });
      } else {
        values[field.name] = [];
      }
    } else if (field.field_type === 'boolean') {
      values[field.name] = typeof raw === 'boolean' ? raw : false;
    } else if (raw !== undefined && raw !== null) {
      values[field.name] = String(raw);
    } else {
      values[field.name] = '';
    }
  }
  return values;
}

function buildSampleValues(doc: RegisteredDocType, metadata: MetadataRegistry): FormValues {
  const values = buildInitialValues(doc);
  for (const field of doc.fields) {
    if (field.read_only && values[field.name] !== '') continue;
    switch (field.field_type) {
      case 'table': {
        const childDoc = field.child_doctype
          ? metadata.resolveLinkTarget(doc.app, field.child_doctype)
          : undefined;
        values[field.name] = childDoc ? [createSampleChildRow(childDoc)] : [];
        break;
      }
      case 'boolean':
        values[field.name] = typeof field.default === 'boolean' ? field.default : true;
        break;
      case 'integer':
        values[field.name] = field.default !== undefined ? String(field.default) : '3';
        break;
      case 'decimal':
        values[field.name] = field.scale && field.scale > 0 ? '250000.50' : '2500000';
        break;
      case 'date':
        values[field.name] = '2026-12-08';
        break;
      case 'select':
        values[field.name] = field.options?.[0] ?? '';
        break;
      case 'link':
        values[field.name] = `${(field.target_doctype ?? 'DOC').toUpperCase()}-001`;
        break;
      case 'textarea':
        values[field.name] = `Nội dung mẫu cho ${field.label.toLowerCase()}.`;
        break;
      case 'text':
        if (!values[field.name]) {
          values[field.name] = field.name.includes('code')
            ? `${doc.name.slice(0, 3).toUpperCase()}-001`
            : `${field.label} mẫu`;
        }
        break;
    }
  }
  return values;
}

function toPayload(
  doc: RegisteredDocType,
  values: FormValues,
  metadata: MetadataRegistry
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of doc.fields) {
    const raw = values[field.name];
    if (field.field_type === 'table') {
      const childDoc = field.child_doctype
        ? metadata.resolveLinkTarget(doc.app, field.child_doctype)
        : undefined;
      const rows = Array.isArray(raw) ? raw : [];
      if (rows.length > 0 || field.required) {
        payload[field.name] = childDoc ? childRowsToPayload(childDoc, rows) : rows;
      }
      continue;
    }
    if (field.field_type === 'boolean') {
      payload[field.name] = Boolean(raw);
      continue;
    }
    const text = typeof raw === 'string' ? raw : '';
    if (text === '') {
      continue;
    }
    if (field.field_type === 'integer') {
      const trimmed = text.trim();
      if (/^[+-]?\d+$/.test(trimmed)) {
        const parsed = Number.parseInt(trimmed, 10);
        payload[field.name] = Number.isSafeInteger(parsed) ? parsed : trimmed;
      } else {
        payload[field.name] = text;
      }
      continue;
    }
    payload[field.name] = text;
  }
  return payload;
}

interface FieldSection {
  title: string;
  fields: FieldMetadata[];
}

function groupFieldsBySection(fields: FieldMetadata[]): FieldSection[] {
  const sections: FieldSection[] = [];
  const byTitle = new Map<string, FieldSection>();

  for (const field of fields) {
    const title = field.section?.trim() || 'Thông tin chung';
    let group = byTitle.get(title);
    if (!group) {
      group = { title, fields: [] };
      byTitle.set(title, group);
      sections.push(group);
    }
    group.fields.push(field);
  }
  return sections;
}

function statusTagColor(status: DocumentState): string {
  if (status === 'submitted') return 'green';
  if (status === 'cancelled') return 'red';
  return 'orange';
}

export function DocTypePanel(props: IDockviewPanelProps<DocTypePanelParams>) {
  const { app, name } = props.params;
  const { metadata, health, authToken, principal, openSessionDialog } = useWorkbench();
  const baseId = useId();
  const errorSummaryRef = useRef<HTMLDivElement | null>(null);

  const canUseDocs = Boolean(health?.documents_enabled && authToken && principal);

  const cached = metadata.getDocType(app, name);
  const [doc, setDoc] = useState<RegisteredDocType | undefined>(cached);
  const [loading, setLoading] = useState(!cached);
  const [loadError, setLoadError] = useState('');

  const [activeTab, setActiveTab] = useState<string>(canUseDocs ? 'list' : 'form');

  // List view state
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState('');
  const [listResult, setListResult] = useState<ListResult | null>(null);

  // Selected document & form state
  const [activeRecord, setActiveRecord] = useState<DocumentRecord | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => newIdempotencyKey());
  const [values, setValues] = useState<FormValues>(() =>
    cached ? buildInitialValues(cached) : {}
  );
  const [busy, setBusy] = useState(false);
  const [validationErrors, setValidationErrors] = useState<ValidationError[]>([]);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    title: string;
    text: string;
  } | null>(null);
  const [lastPayload, setLastPayload] = useState<Record<string, unknown> | null>(null);

  // Audit trail & workflow actions state
  const [audits, setAudits] = useState<AuditEntry[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [availableActions, setAvailableActions] = useState<AvailableAction[]>([]);
  const [pendingCommentAction, setPendingCommentAction] = useState<AvailableAction | null>(null);
  const [workflowComment, setWorkflowComment] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoadError('');
    fetch(`/api/doctypes/${encodeURIComponent(app)}/${encodeURIComponent(name)}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) {
          throw new Error(`Không tải được metadata ${app}.${name} (HTTP ${res.status})`);
        }
        return res.json() as Promise<RegisteredDocType>;
      })
      .then((fresh) => {
        setDoc(fresh);
        setValues((prev) => {
          if (Object.keys(prev).length > 0) return prev;
          return buildInitialValues(fresh);
        });
        setLoading(false);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setLoadError(String(err));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [app, name]);

  const authHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authToken) {
      h.Authorization = `Bearer ${authToken}`;
    }
    return h;
  }, [authToken]);

  const fetchList = useCallback(async () => {
    if (!canUseDocs) return;
    setListLoading(true);
    setListError('');
    try {
      const qs = new URLSearchParams({ limit: '50', offset: '0' });
      if (statusFilter !== 'all') {
        qs.set('status', statusFilter);
      }
      const res = await fetch(
        `/api/docs/${encodeURIComponent(app)}/${encodeURIComponent(name)}?${qs.toString()}`,
        { headers: { Authorization: `Bearer ${authToken}` } }
      );
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body.message || `Lỗi tải danh sách (HTTP ${res.status})`);
      }
      setListResult(body as ListResult);
    } catch (err) {
      setListError(String(err));
    } finally {
      setListLoading(false);
    }
  }, [app, name, authToken, canUseDocs, statusFilter]);

  const fetchAudit = useCallback(
    async (recordId: string) => {
      if (!canUseDocs) return;
      setAuditLoading(true);
      setAuditError('');
      try {
        const res = await fetch(
          `/api/docs/${encodeURIComponent(app)}/${encodeURIComponent(name)}/${encodeURIComponent(recordId)}/audit`,
          { headers: { Authorization: `Bearer ${authToken}` } }
        );
        const body = await res.json();
        if (!res.ok) {
          throw new Error(body.message || `Không tải được lịch sử audit (HTTP ${res.status})`);
        }
        setAudits(body as AuditEntry[]);
      } catch (err) {
        setAuditError(String(err));
      } finally {
        setAuditLoading(false);
      }
    },
    [app, name, authToken, canUseDocs]
  );

  const fetchAvailableActions = useCallback(
    async (recordId: string) => {
      if (!canUseDocs || !doc?.workflow) {
        setAvailableActions([]);
        return;
      }
      try {
        const res = await fetch(
          `/api/docs/${encodeURIComponent(app)}/${encodeURIComponent(name)}/${encodeURIComponent(recordId)}/actions`,
          { headers: { Authorization: `Bearer ${authToken}` } }
        );
        if (!res.ok) {
          setAvailableActions([]);
          return;
        }
        const items = (await res.json()) as AvailableAction[];
        setAvailableActions(items);
      } catch {
        setAvailableActions([]);
      }
    },
    [app, name, authToken, canUseDocs, doc?.workflow]
  );

  useEffect(() => {
    if (canUseDocs && activeTab === 'list') {
      void fetchList();
    }
  }, [canUseDocs, activeTab, fetchList]);

  useEffect(() => {
    if (canUseDocs && activeTab === 'audit' && activeRecord) {
      void fetchAudit(activeRecord.id);
    }
  }, [canUseDocs, activeTab, activeRecord, fetchAudit]);

  useEffect(() => {
    if (canUseDocs && activeRecord && doc?.workflow) {
      void fetchAvailableActions(activeRecord.id);
    } else {
      setAvailableActions([]);
    }
  }, [canUseDocs, activeRecord, doc?.workflow, fetchAvailableActions]);

  const sections = useMemo(() => (doc ? groupFieldsBySection(doc.fields) : []), [doc]);

  const listColumns = useMemo(() => {
    if (!doc) return [];
    const marked = doc.fields.filter((f) => f.in_list_view && f.field_type !== 'table');
    return marked.length > 0
      ? marked
      : doc.fields.filter((f) => f.field_type !== 'table').slice(0, 3);
  }, [doc]);

  const fieldErrorMap = useMemo(() => {
    const map = new Map<string, ValidationError[]>();
    for (const err of validationErrors) {
      if (!err.field) continue;
      const list = map.get(err.field) ?? [];
      list.push(err);
      map.set(err.field, list);
    }
    return map;
  }, [validationErrors]);

  function focusFirstValidationError(errors: ValidationError[]) {
    requestAnimationFrame(() => {
      const firstField = errors.find((err) => err.field)?.field;
      const firstInput = firstField
        ? document.getElementById(`${baseId}-field-${firstField}`)
        : null;
      if (firstInput) {
        firstInput.focus();
      } else {
        errorSummaryRef.current?.focus();
      }
    });
  }

  function updateField(fieldName: string, nextValue: FormFieldValue, clearPath?: string) {
    setValues((prev) => ({ ...prev, [fieldName]: nextValue }));
    const targetPath = clearPath ?? fieldName;
    setValidationErrors((prev) =>
      prev.filter((e) => e.field !== targetPath && e.field !== fieldName)
    );
  }

  function startNewDraft() {
    if (!doc) return;
    setActiveRecord(null);
    setIdempotencyKey(newIdempotencyKey());
    setValues(buildInitialValues(doc));
    setValidationErrors([]);
    setFeedback(null);
    setAudits([]);
    setAvailableActions([]);
    setPendingCommentAction(null);
    setWorkflowComment('');
    setActiveTab('form');
  }

  function openExistingRecord(record: DocumentRecord) {
    if (!doc) return;
    setActiveRecord(record);
    setValues(recordToFormValues(doc, record, metadata));
    setValidationErrors([]);
    setFeedback(null);
    setPendingCommentAction(null);
    setWorkflowComment('');
    setActiveTab('form');
  }

  async function handleStatelessValidate() {
    if (!doc || busy) return;
    const payload = toPayload(doc, values, metadata);
    setLastPayload(payload);
    setBusy(true);
    setFeedback(null);
    setValidationErrors([]);

    try {
      const res = await fetch(
        `/api/doctypes/${encodeURIComponent(doc.app)}/${encodeURIComponent(doc.name)}/validate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        }
      );
      if (!res.ok && res.status !== 422) {
        throw new Error(`Lỗi máy chủ kiểm định (HTTP ${res.status})`);
      }
      const data = (await res.json()) as ValidationResponse;
      if (data.valid) {
        setFeedback({
          type: 'success',
          title: 'Hợp lệ theo kiểm định máy chủ',
          text: `Payload thỏa mãn toàn bộ ràng buộc của ${data.app}.${data.doctype} (v${data.version}).`,
        });
      } else {
        setValidationErrors(data.errors);
        focusFirstValidationError(data.errors);
      }
    } catch (err) {
      setFeedback({ type: 'error', title: 'Lỗi kiểm định', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveDocument(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!doc || busy) return;
    if (!canUseDocs) {
      await handleStatelessValidate();
      return;
    }

    const payload = toPayload(doc, values, metadata);
    setLastPayload(payload);
    setBusy(true);
    setFeedback(null);
    setValidationErrors([]);

    try {
      let res: Response;
      if (!activeRecord) {
        res = await fetch(
          `/api/docs/${encodeURIComponent(doc.app)}/${encodeURIComponent(doc.name)}`,
          {
            method: 'POST',
            headers: { ...authHeaders(), 'Idempotency-Key': idempotencyKey },
            body: JSON.stringify({ data: payload }),
          }
        );
      } else {
        res = await fetch(
          `/api/docs/${encodeURIComponent(doc.app)}/${encodeURIComponent(doc.name)}/${encodeURIComponent(activeRecord.id)}`,
          {
            method: 'PATCH',
            headers: authHeaders(),
            body: JSON.stringify({ expected_version: activeRecord.version, data: payload }),
          }
        );
      }

      const body = await res.json();
      if (res.status === 422 && Array.isArray(body.errors)) {
        setValidationErrors(body.errors as ValidationError[]);
        focusFirstValidationError(body.errors as ValidationError[]);
        return;
      }
      if (!res.ok) {
        throw new Error(body.message || `Lưu thất bại (HTTP ${res.status})`);
      }

      const saved = body as DocumentRecord;
      setActiveRecord(saved);
      setValues(recordToFormValues(doc, saved, metadata));
      setIdempotencyKey(newIdempotencyKey());
      setFeedback({
        type: 'success',
        title: activeRecord ? 'Đã cập nhật bản nháp' : 'Đã tạo chứng từ mới',
        text: `${saved.doc_no ? `${saved.doc_no} · ` : ''}ID ${saved.id} · trạng thái ${saved.status} · v${saved.version}.`,
      });
      void fetchList();
    } catch (err) {
      setFeedback({ type: 'error', title: 'Không thể lưu bản ghi', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleLifecycle(action: 'submit' | 'cancel') {
    if (!doc || !activeRecord || !canUseDocs || busy) return;
    setBusy(true);
    setFeedback(null);
    setValidationErrors([]);
    try {
      const res = await fetch(
        `/api/docs/${encodeURIComponent(doc.app)}/${encodeURIComponent(doc.name)}/${encodeURIComponent(activeRecord.id)}/${action}`,
        {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ expected_version: activeRecord.version }),
        }
      );
      const body = await res.json();
      if (res.status === 422 && Array.isArray(body.errors)) {
        setValidationErrors(body.errors as ValidationError[]);
        focusFirstValidationError(body.errors as ValidationError[]);
        return;
      }
      if (!res.ok) {
        throw new Error(body.message || `Thao tác ${action} bị từ chối (HTTP ${res.status})`);
      }
      const updated = body as DocumentRecord;
      setActiveRecord(updated);
      setValues(recordToFormValues(doc, updated, metadata));
      setFeedback({
        type: 'success',
        title: action === 'submit' ? 'Đã Submit chứng từ' : 'Đã hủy (Cancel) chứng từ',
        text: `${updated.doc_no ? `${updated.doc_no} · ` : ''}ID ${updated.id} · trạng thái ${updated.status} · v${updated.version}.`,
      });
      void fetchList();
    } catch (err) {
      setFeedback({ type: 'error', title: 'Chuyển trạng thái thất bại', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  async function handleWorkflowAction(action: AvailableAction, commentText?: string) {
    if (!doc || !activeRecord || !canUseDocs || busy) return;
    if (action.require_comment && (!commentText || !commentText.trim())) {
      setPendingCommentAction(action);
      setWorkflowComment('');
      return;
    }
    setBusy(true);
    setFeedback(null);
    setValidationErrors([]);
    try {
      const res = await fetch(
        `/api/docs/${encodeURIComponent(doc.app)}/${encodeURIComponent(doc.name)}/${encodeURIComponent(activeRecord.id)}/workflow`,
        {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            expected_version: activeRecord.version,
            action: action.action,
            comment: commentText?.trim() || undefined,
          }),
        }
      );
      const body = await res.json();
      if (res.status === 422 && Array.isArray(body.errors)) {
        setValidationErrors(body.errors as ValidationError[]);
        focusFirstValidationError(body.errors as ValidationError[]);
        return;
      }
      if (!res.ok) {
        throw new Error(body.message || `Thao tác quy trình thất bại (HTTP ${res.status})`);
      }
      const updated = body as DocumentRecord;
      setActiveRecord(updated);
      setValues(recordToFormValues(doc, updated, metadata));
      setPendingCommentAction(null);
      setWorkflowComment('');
      setFeedback({
        type: 'success',
        title: `Đã thực hiện: ${action.label}`,
        text: `${updated.doc_no ? `${updated.doc_no} · ` : ''}quy trình: ${updated.workflow_state ?? updated.status}${updated.required_role ? ` (cần duyệt: ${updated.required_role})` : ''} · v${updated.version}.`,
      });
      void fetchList();
      void fetchAvailableActions(updated.id);
    } catch (err) {
      setFeedback({ type: 'error', title: 'Chuyển quy trình thất bại', text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="panel panel-center">
        <Spin tip={`Đang tải metadata ${app}.${name}...`} />
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="panel">
        <Alert type="error" content={loadError || `Không tìm thấy DocType ${app}.${name}.`} />
      </div>
    );
  }

  const headingId = `${baseId}-heading`;
  const initialWorkflowState = doc.workflow?.states.find((s) => s.is_initial)?.name;
  const isFormLocked = Boolean(
    activeRecord &&
      (activeRecord.status !== 'draft' ||
        (initialWorkflowState && activeRecord.workflow_state !== initialWorkflowState))
  );
  const showDocNoColumn = Boolean(doc.naming_series);
  const showWorkflowColumn = Boolean(doc.workflow);
  const workflowStateLabel = (stateName?: string) => {
    if (!stateName) return '—';
    return doc.workflow?.states.find((s) => s.name === stateName)?.label ?? stateName;
  };

  return (
    <div className="panel">
      <div className="panel-header">
        <div>
          <div className="panel-title-row">
            <h2 id={headingId} className="panel-h1">
              {doc.label}
            </h2>
            <Tag color="gray" size="small">
              {doc.app}.{doc.name} · v{doc.version}
            </Tag>
            <Tag color={doc.is_submittable ? 'arcoblue' : 'green'} size="small">
              {doc.is_submittable ? 'Submittable (Draft → Submitted → Cancelled)' : 'Standard'}
            </Tag>
            {doc.naming_series && (
              <Tag color="purple" size="small">
                Series: {doc.naming_series}
              </Tag>
            )}
          </div>
          {doc.description && <p className="panel-subtitle">{doc.description}</p>}
        </div>
        {canUseDocs && (
          <div className="panel-actions">
            <Button type="primary" size="small" onClick={startNewDraft}>
              + Tạo mới
            </Button>
          </div>
        )}
      </div>

      {loadError && <Alert type="warning" className="panel-alert" content={loadError} />}

      {!canUseDocs && (
        <Alert
          type="info"
          className="panel-alert"
          content={
            health?.documents_enabled
              ? 'Document Engine đã sẵn sàng trên máy chủ. Đăng nhập bằng Bearer JWT để xem danh sách và lưu dữ liệu thật.'
              : 'Đang chạy ở chế độ xem metadata & kiểm định (chưa cấu hình OVF_AUTH_SECRET / DATABASE_URL trên máy chủ).'
          }
          action={
            health?.documents_enabled ? (
              <Button size="mini" type="primary" onClick={openSessionDialog}>
                Đăng nhập JWT
              </Button>
            ) : undefined
          }
        />
      )}

      <Tabs activeTab={activeTab} onChange={setActiveTab} type="line">
        {canUseDocs && (
          <Tabs.TabPane
            key="list"
            title={`Danh sách${listResult ? ` (${listResult.total})` : ''}`}
          >
            <div className="list-toolbar">
              <div className="list-filters">
                <label htmlFor={`${baseId}-status`} className="field-label">
                  Trạng thái:
                </label>
                <select
                  id={`${baseId}-status`}
                  className="control control-inline"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                >
                  <option value="all">Tất cả</option>
                  <option value="draft">Draft</option>
                  <option value="submitted">Submitted</option>
                  <option value="cancelled">Cancelled</option>
                </select>
              </div>
              <div className="panel-actions">
                <Button size="small" onClick={() => void fetchList()} loading={listLoading}>
                  Làm mới
                </Button>
                <Button size="small" type="primary" onClick={startNewDraft}>
                  + Tạo {doc.label}
                </Button>
              </div>
            </div>

            {listError && <Alert type="error" className="panel-alert" content={listError} />}

            {listLoading && !listResult ? (
              <div className="panel-center">
                <Spin tip="Đang tải danh sách bản ghi..." />
              </div>
            ) : (
              <div className="schema-table-wrap">
                <table className="schema-table">
                  <caption>
                    Danh sách bản ghi {doc.app}.{doc.name} (Tenant: {principal?.tenant_id})
                  </caption>
                  <thead>
                    <tr>
                      {showDocNoColumn && <th scope="col">Số chứng từ</th>}
                      {listColumns.map((col) => (
                        <th key={col.name} scope="col">
                          {col.label}
                        </th>
                      ))}
                      <th scope="col">Trạng thái</th>
                      {showWorkflowColumn && <th scope="col">Quy trình</th>}
                      <th scope="col">Phiên bản</th>
                      <th scope="col">Cập nhật</th>
                      <th scope="col">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!listResult || listResult.items.length === 0 ? (
                      <tr>
                        <td
                          colSpan={
                            listColumns.length +
                            4 +
                            (showDocNoColumn ? 1 : 0) +
                            (showWorkflowColumn ? 1 : 0)
                          }
                          className="table-empty-cell"
                        >
                          Chưa có bản ghi nào. Nhấn &ldquo;+ Tạo {doc.label}&rdquo; để khởi tạo bản
                          nháp đầu tiên.
                        </td>
                      </tr>
                    ) : (
                      listResult.items.map((row) => (
                        <tr key={row.id}>
                          {showDocNoColumn && (
                            <td>
                              <code>{row.doc_no ?? '—'}</code>
                            </td>
                          )}
                          {listColumns.map((col) => {
                            const val = row.data[col.name];
                            const formatted =
                              val === undefined || val === null
                                ? '—'
                                : typeof val === 'boolean'
                                  ? val
                                    ? 'Có'
                                    : 'Không'
                                  : String(val);
                            return <td key={col.name}>{formatted}</td>;
                          })}
                          <td>
                            <Tag color={statusTagColor(row.status)} size="small">
                              {row.status}
                            </Tag>
                          </td>
                          {showWorkflowColumn && (
                            <td>
                              <Tag color="arcoblue" size="small">
                                {workflowStateLabel(row.workflow_state)}
                              </Tag>
                            </td>
                          )}
                          <td>
                            <code>v{row.version}</code>
                          </td>
                          <td className="mono-muted">
                            {new Date(row.updated_at).toLocaleString('vi-VN')}
                          </td>
                          <td>
                            <Button size="mini" onClick={() => openExistingRecord(row)}>
                              Mở
                            </Button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </Tabs.TabPane>
        )}

        <Tabs.TabPane
          key="form"
          title={
            activeRecord
              ? `${activeRecord.doc_no ?? 'Bản ghi'} · v${activeRecord.version}`
              : 'Biểu mẫu & Kiểm định'
          }
        >
          {activeRecord && (
            <div className="record-banner">
              <div className="record-banner-meta">
                {activeRecord.doc_no && (
                  <Tag color="purple">
                    <strong>{activeRecord.doc_no}</strong>
                  </Tag>
                )}
                <Tag color={statusTagColor(activeRecord.status)}>{activeRecord.status}</Tag>
                {activeRecord.workflow_state && (
                  <Tag color="arcoblue">
                    Quy trình: {workflowStateLabel(activeRecord.workflow_state)}
                  </Tag>
                )}
                {activeRecord.required_role && (
                  <Tag color="gold">
                    Cấp duyệt: {activeRecord.required_role}
                    {activeRecord.workflow_rule_version
                      ? ` (rule v${activeRecord.workflow_rule_version})`
                      : ''}
                  </Tag>
                )}
                <code>{activeRecord.id}</code>
                <span className="mono-muted">
                  v{activeRecord.version} · tạo bởi {activeRecord.created_by} · cập nhật bởi{' '}
                  {activeRecord.updated_by}
                </span>
              </div>
              <div className="panel-actions">
                {doc.workflow ? (
                  availableActions.map((act) => (
                    <Button
                      key={act.action}
                      size="small"
                      type={act.target_doc_status === 'submitted' ? 'primary' : 'secondary'}
                      status={
                        act.target_doc_status === 'cancelled' || act.action === 'reject'
                          ? 'danger'
                          : act.target_doc_status === 'submitted'
                            ? 'success'
                            : undefined
                      }
                      loading={busy}
                      onClick={() => void handleWorkflowAction(act)}
                    >
                      {act.label}
                    </Button>
                  ))
                ) : (
                  <>
                    {doc.is_submittable && activeRecord.status === 'draft' && (
                      <Button
                        size="small"
                        type="primary"
                        status="success"
                        loading={busy}
                        onClick={() => void handleLifecycle('submit')}
                      >
                        Submit chứng từ
                      </Button>
                    )}
                    {doc.is_submittable && activeRecord.status === 'submitted' && (
                      <Button
                        size="small"
                        status="danger"
                        loading={busy}
                        onClick={() => void handleLifecycle('cancel')}
                      >
                        Hủy (Cancel)
                      </Button>
                    )}
                  </>
                )}
                <Button size="small" onClick={startNewDraft}>
                  Bản nháp mới
                </Button>
              </div>
              {pendingCommentAction && (
                <div className="workflow-comment-bar">
                  <label htmlFor={`${baseId}-wf-comment`} className="field-label">
                    Ghi chú bắt buộc cho &ldquo;{pendingCommentAction.label}&rdquo;:
                  </label>
                  <input
                    id={`${baseId}-wf-comment`}
                    type="text"
                    className="control control-inline workflow-comment-input"
                    value={workflowComment}
                    onChange={(ev) => setWorkflowComment(ev.target.value)}
                    placeholder="Nhập lý do / ý kiến xử lý..."
                  />
                  <Button
                    size="small"
                    type="primary"
                    loading={busy}
                    onClick={() => void handleWorkflowAction(pendingCommentAction, workflowComment)}
                  >
                    Xác nhận {pendingCommentAction.label}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => {
                      setPendingCommentAction(null);
                      setWorkflowComment('');
                    }}
                  >
                    Đóng
                  </Button>
                </div>
              )}
            </div>
          )}

          {isFormLocked && (
            <Alert
              type="warning"
              className="panel-alert"
              content="Chứng từ đang ở trạng thái khóa chỉnh sửa trực tiếp (đang chờ duyệt, đã phê duyệt hoặc đã hủy theo SPEC 003/008)."
            />
          )}

          <div aria-live="polite" className="validation-live">
            {feedback && (
              <Alert
                type={feedback.type}
                className="panel-alert"
                title={feedback.title}
                content={feedback.text}
              />
            )}

            {validationErrors.length > 0 && (
              <div ref={errorSummaryRef} tabIndex={-1} role="alert" className="error-summary">
                <strong>Máy chủ phát hiện {validationErrors.length} lỗi kiểm định:</strong>
                <ul>
                  {validationErrors.map((err, idx) => (
                    <li key={`${err.field ?? 'root'}-${err.code}-${idx}`}>
                      {err.field ? <code>{err.field}</code> : 'payload'}: {err.message}{' '}
                      <span className="mono-muted">({err.code})</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <form
            className="metadata-form"
            aria-labelledby={headingId}
            noValidate
            onSubmit={handleSaveDocument}
          >
            {sections.map((section) => (
              <fieldset key={section.title} className="form-fieldset">
                <legend className="form-legend">{section.title}</legend>
                <div className="form-grid">
                  {section.fields.map((field) => {
                    const inputId = `${baseId}-field-${field.name}`;
                    const descId = field.description ? `${inputId}-desc` : undefined;
                    const errors = fieldErrorMap.get(field.name) ?? [];
                    const errorId = errors.length > 0 ? `${inputId}-err` : undefined;
                    const describedBy =
                      [descId, errorId].filter(Boolean).join(' ') || undefined;
                    const hasError = errors.length > 0;
                    const value = values[field.name];
                    const locked = isFormLocked || field.read_only;

                    if (field.field_type === 'table') {
                      const childDoc = field.child_doctype
                        ? metadata.resolveLinkTarget(doc.app, field.child_doctype)
                        : undefined;
                      const rows = Array.isArray(value) ? value : [];
                      return (
                        <div key={field.name} className="field-group">
                          <div className="field-label-row">
                            <span className="field-label">
                              {field.label}
                              {field.required && (
                                <span className="required-mark" aria-hidden="true">
                                  {' '}
                                  *
                                </span>
                              )}
                            </span>
                            <span className="field-type-badge">
                              table ({field.child_doctype})
                            </span>
                          </div>
                          {field.description && (
                            <p id={descId} className="field-hint">
                              {field.description}
                            </p>
                          )}
                          {childDoc ? (
                            <ChildTableEditor
                              baseId={baseId}
                              parentApp={doc.app}
                              field={field}
                              childDoc={childDoc}
                              rows={rows}
                              locked={locked}
                              fieldErrorMap={fieldErrorMap}
                              onChange={(nextRows, clearedPath) =>
                                updateField(field.name, nextRows, clearedPath)
                              }
                            />
                          ) : (
                            <Alert
                              type="warning"
                              content={`Không tìm thấy child DocType: ${field.child_doctype}`}
                            />
                          )}
                          {hasError && (
                            <p id={errorId} className="field-error">
                              {errors.map((err) => err.message).join('; ')}
                            </p>
                          )}
                        </div>
                      );
                    }

                    if (field.field_type === 'boolean') {
                      return (
                        <div key={field.name} className="field-group field-group-checkbox">
                          <div className="checkbox-row">
                            <input
                              id={inputId}
                              name={field.name}
                              type="checkbox"
                              checked={Boolean(value)}
                              disabled={locked}
                              aria-invalid={hasError || undefined}
                              aria-describedby={describedBy}
                              onChange={(ev) => updateField(field.name, ev.target.checked)}
                            />
                            <label htmlFor={inputId} className="checkbox-label">
                              {field.label}
                              {field.required && (
                                <span className="required-mark" aria-hidden="true">
                                  {' '}
                                  *
                                </span>
                              )}
                            </label>
                          </div>
                          {field.description && (
                            <p id={descId} className="field-hint">
                              {field.description}
                            </p>
                          )}
                          {hasError && (
                            <p id={errorId} className="field-error">
                              {errors.map((err) => err.message).join('; ')}
                            </p>
                          )}
                        </div>
                      );
                    }

                    const linkedTarget =
                      field.field_type === 'link' && field.target_doctype
                        ? metadata.resolveLinkTarget(doc.app, field.target_doctype)
                        : undefined;

                    return (
                      <div key={field.name} className="field-group">
                        <div className="field-label-row">
                          <label htmlFor={inputId} className="field-label">
                            {field.label}
                            {field.required && (
                              <span className="required-mark" aria-hidden="true">
                                {' '}
                                *
                              </span>
                            )}
                          </label>
                          <span className="field-type-badge">
                            {field.field_type}
                            {field.scale !== undefined ? `(${field.scale})` : ''}
                            {field.unique ? ' · unique' : ''}
                            {field.read_only ? ' · chỉ đọc' : ''}
                          </span>
                        </div>

                        {field.description && (
                          <p id={descId} className="field-hint">
                            {field.description}
                          </p>
                        )}

                        {field.field_type === 'textarea' ? (
                          <textarea
                            id={inputId}
                            name={field.name}
                            className={hasError ? 'control is-invalid' : 'control'}
                            rows={3}
                            required={field.required}
                            readOnly={locked}
                            aria-invalid={hasError || undefined}
                            aria-describedby={describedBy}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(ev) => updateField(field.name, ev.target.value)}
                          />
                        ) : field.field_type === 'select' ? (
                          <select
                            id={inputId}
                            name={field.name}
                            className={hasError ? 'control is-invalid' : 'control'}
                            required={field.required}
                            disabled={locked}
                            aria-invalid={hasError || undefined}
                            aria-describedby={describedBy}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(ev) => updateField(field.name, ev.target.value)}
                          >
                            <option value="">-- Chọn {field.label.toLowerCase()} --</option>
                            {(field.options ?? []).map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                        ) : field.field_type === 'link' ? (
                          <LinkInput
                            id={inputId}
                            name={field.name}
                            value={typeof value === 'string' ? value : ''}
                            targetDoc={linkedTarget}
                            targetName={field.target_doctype}
                            required={field.required}
                            readOnly={locked}
                            hasError={hasError}
                            describedBy={describedBy}
                            onChange={(next) => updateField(field.name, next)}
                          />
                        ) : field.field_type === 'date' ? (
                          <input
                            id={inputId}
                            name={field.name}
                            type="date"
                            className={hasError ? 'control is-invalid' : 'control'}
                            required={field.required}
                            readOnly={locked}
                            aria-invalid={hasError || undefined}
                            aria-describedby={describedBy}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(ev) => updateField(field.name, ev.target.value)}
                          />
                        ) : field.field_type === 'decimal' ? (
                          <input
                            id={inputId}
                            name={field.name}
                            type="text"
                            inputMode="decimal"
                            className={
                              hasError ? 'control control-mono is-invalid' : 'control control-mono'
                            }
                            required={field.required}
                            readOnly={locked}
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            aria-invalid={hasError || undefined}
                            aria-describedby={describedBy}
                            placeholder={field.scale === 0 ? 'Ví dụ: 10000000' : 'Ví dụ: 125000.50'}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(ev) => updateField(field.name, ev.target.value)}
                          />
                        ) : field.field_type === 'integer' ? (
                          <input
                            id={inputId}
                            name={field.name}
                            type="text"
                            inputMode="numeric"
                            className={
                              hasError ? 'control control-mono is-invalid' : 'control control-mono'
                            }
                            required={field.required}
                            readOnly={locked}
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            aria-invalid={hasError || undefined}
                            aria-describedby={describedBy}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(ev) => updateField(field.name, ev.target.value)}
                          />
                        ) : (
                          <input
                            id={inputId}
                            name={field.name}
                            type="text"
                            className={hasError ? 'control is-invalid' : 'control'}
                            required={field.required}
                            readOnly={locked}
                            autoCorrect={field.name.includes('code') ? 'off' : undefined}
                            autoCapitalize={field.name.includes('code') ? 'none' : undefined}
                            spellCheck={field.name.includes('code') ? false : undefined}
                            aria-invalid={hasError || undefined}
                            aria-describedby={describedBy}
                            value={typeof value === 'string' ? value : ''}
                            onChange={(ev) => updateField(field.name, ev.target.value)}
                          />
                        )}

                        {hasError && (
                          <p id={errorId} className="field-error">
                            {errors.map((err) => err.message).join('; ')}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </fieldset>
            ))}

            <div className="form-actions">
              {canUseDocs && !isFormLocked && (
                <Button htmlType="submit" type="primary" loading={busy}>
                  {activeRecord ? 'Cập nhật bản nháp' : 'Lưu bản nháp'}
                </Button>
              )}
              <Button
                htmlType={canUseDocs ? 'button' : 'submit'}
                type={canUseDocs ? 'secondary' : 'primary'}
                loading={busy}
                onClick={canUseDocs ? () => void handleStatelessValidate() : undefined}
              >
                Kiểm định phía máy chủ
              </Button>
              {!isFormLocked && (
                <>
                  <Button
                    htmlType="button"
                    onClick={() => {
                      setValues(buildSampleValues(doc, metadata));
                      setValidationErrors([]);
                      setFeedback(null);
                    }}
                  >
                    Điền dữ liệu mẫu
                  </Button>
                  <Button
                    htmlType="button"
                    onClick={() => {
                      setValues(
                        activeRecord
                          ? recordToFormValues(doc, activeRecord, metadata)
                          : buildInitialValues(doc)
                      );
                      setValidationErrors([]);
                      setFeedback(null);
                      setLastPayload(null);
                    }}
                  >
                    Đặt lại biểu mẫu
                  </Button>
                </>
              )}
            </div>
          </form>

          {lastPayload && (
            <details className="payload-preview">
              <summary>JSON payload gửi gần nhất</summary>
              <pre>{JSON.stringify(lastPayload, null, 2)}</pre>
            </details>
          )}
        </Tabs.TabPane>

        {canUseDocs && activeRecord && (
          <Tabs.TabPane key="audit" title="Lịch sử Audit">
            {auditError && <Alert type="error" className="panel-alert" content={auditError} />}
            {auditLoading ? (
              <Spin tip="Đang tải lịch sử audit..." />
            ) : (
              <div className="schema-table-wrap">
                <table className="schema-table">
                  <caption>Nhật ký thay đổi bất biến cho chứng từ {activeRecord.id}</caption>
                  <thead>
                    <tr>
                      <th scope="col">Phiên bản</th>
                      <th scope="col">Hành động</th>
                      <th scope="col">Người thực hiện</th>
                      <th scope="col">Ghi chú</th>
                      <th scope="col">Thời điểm</th>
                      <th scope="col">Snapshot</th>
                    </tr>
                  </thead>
                  <tbody>
                    {audits.map((entry) => (
                      <tr key={entry.version}>
                        <td>
                          <code>v{entry.version}</code>
                        </td>
                        <td>
                          <Tag size="small">{entry.action}</Tag>
                        </td>
                        <td>
                          <code>{entry.actor_id}</code>
                        </td>
                        <td>{entry.comment ?? '—'}</td>
                        <td className="mono-muted">
                          {new Date(entry.created_at).toLocaleString('vi-VN')}
                        </td>
                        <td>
                          <code className="audit-json">{JSON.stringify(entry.data_snapshot)}</code>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Tabs.TabPane>
        )}

        <Tabs.TabPane key="schema" title={`Metadata (${doc.fields.length} trường)`}>
          <div className="schema-table-wrap">
            <table className="schema-table">
              <caption>
                Định nghĩa trường của {doc.app}.{doc.name} (phiên bản {doc.version}
                {doc.naming_series ? ` · series ${doc.naming_series}` : ''}
                {doc.title_field ? ` · title_field=${doc.title_field}` : ''})
              </caption>
              <thead>
                <tr>
                  <th scope="col">Tên trường</th>
                  <th scope="col">Nhãn</th>
                  <th scope="col">Kiểu</th>
                  <th scope="col">Nhóm</th>
                  <th scope="col">Bắt buộc</th>
                  <th scope="col">Ràng buộc / Mặc định</th>
                </tr>
              </thead>
              <tbody>
                {doc.fields.map((f) => {
                  const notes: string[] = [];
                  if (f.unique) notes.push('unique');
                  if (f.read_only) notes.push('read_only');
                  if (f.in_list_view) notes.push('in_list_view');
                  if (f.scale !== undefined) notes.push(`scale=${f.scale}`);
                  if (f.target_doctype) notes.push(`link→${f.target_doctype}`);
                  if (f.child_doctype) notes.push(`table→${f.child_doctype}`);
                  if (f.options && f.options.length > 0) {
                    notes.push(`options=[${f.options.join(', ')}]`);
                  }
                  if (f.default !== undefined) {
                    notes.push(`default=${JSON.stringify(f.default)}`);
                  }
                  return (
                    <tr key={f.name}>
                      <td>
                        <code>{f.name}</code>
                      </td>
                      <td>{f.label}</td>
                      <td>
                        <code>{f.field_type}</code>
                      </td>
                      <td>{f.section ?? 'Thông tin chung'}</td>
                      <td>{f.required ? 'Có' : 'Không'}</td>
                      <td>{notes.length > 0 ? notes.join(' · ') : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {doc.workflow && (
            <div className="workflow-meta-box">
              <h3 className="panel-h2">
                Quy trình phê duyệt (Workflow v{doc.workflow.version}
                {doc.workflow.routing_rule ? ` · ZEN rule: ${doc.workflow.routing_rule}` : ''})
              </h3>
              <div className="schema-table-wrap">
                <table className="schema-table">
                  <caption>Danh sách chuyển trạng thái hợp lệ</caption>
                  <thead>
                    <tr>
                      <th scope="col">Hành động</th>
                      <th scope="col">Từ trạng thái</th>
                      <th scope="col">Tới trạng thái</th>
                      <th scope="col">Vai trò được phép</th>
                      <th scope="col">Ràng buộc</th>
                    </tr>
                  </thead>
                  <tbody>
                    {doc.workflow.transitions.map((tr) => {
                      const flags: string[] = [];
                      if (tr.forbid_creator) flags.push('cấm người tạo tự duyệt');
                      if (tr.enforce_required_role) flags.push('theo cấp duyệt ZEN');
                      if (tr.require_comment) flags.push('bắt buộc ghi chú');
                      return (
                        <tr key={`${tr.from_state}-${tr.action}`}>
                          <td>
                            <strong>{tr.label}</strong> (<code>{tr.action}</code>)
                          </td>
                          <td>
                            <code>{tr.from_state}</code>
                          </td>
                          <td>
                            <code>{tr.to_state}</code>
                          </td>
                          <td>{tr.allowed_roles.join(', ')}</td>
                          <td>{flags.length > 0 ? flags.join(' · ') : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </Tabs.TabPane>
      </Tabs>
    </div>
  );
}
