import { useRef, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import { Field } from '../ui/Field';
import { auditActions, auditFilterLabel, auditGroups } from './auditActions';

const customOption = 'custom';
const uuidPattern = '[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}';

export type AuditFilters = {
  action: string;
  from: string;
  to: string;
  actorId: string;
  institutionId: string;
};

export function readAuditFilters(params: URLSearchParams): AuditFilters {
  return {
    action: params.get('acao') ?? '',
    actorId: params.get('actorId') ?? '',
    institutionId: params.get('institutionId') ?? '',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  };
}

// Inputs and table timestamps share the browser's local time zone. Each
// calendar boundary is converted independently to respect offset changes.
export function dayBound(day: string, end = false) {
  if (!day) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const date = new Date(day + (end ? 'T23:59:59.999' : 'T00:00:00.000'));
  if (!Number.isFinite(date.getTime()) || date.getDate() !== Number(day.slice(-2))) return undefined;
  return date.toISOString();
}

export function validAuditFilters(filters: AuditFilters) {
  const id = new RegExp('^' + uuidPattern + '$');
  return (!filters.actorId || id.test(filters.actorId)) &&
    (!filters.institutionId || id.test(filters.institutionId)) &&
    (!filters.from || !!dayBound(filters.from)) && (!filters.to || !!dayBound(filters.to)) &&
    (!filters.from || !filters.to || filters.from <= filters.to) && filters.action.length <= 120;
}

export function AuditFilter({ filters, apply }: { filters: AuditFilters; apply: (value: AuditFilters) => void }) {
  const { action } = filters;
  const isListed = auditActions.some(({ code }) => code === action)
    || auditGroups.some(({ prefix }) => prefix === action);
  const [type, setType] = useState(action && !isListed ? customOption : action);
  const [code, setCode] = useState(isListed ? '' : action);
  const [draft, setDraft] = useState(filters);
  const identifiers = useRef<HTMLDetailsElement>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    apply({ ...draft, action: type === customOption ? code.trim() : type });
  }

  return (
    <form className="admin-filters audit-filters" role="search" aria-label="Filtros da auditoria" onSubmit={submit}>
      <Field id="aud-type" label="Tipo de evento">
        <select id="aud-type" value={type} onChange={(event) => setType(event.target.value)}>
          <option value="">Todos os eventos</option>
          {auditGroups.map((group) => (
            <optgroup key={group.prefix} label={group.label}>
              <option value={group.prefix}>Todos em {group.label.toLocaleLowerCase('pt-BR')}</option>
              {auditActions.filter(({ code }) => code.startsWith(group.prefix)).map(({ code, label }) => (
                <option key={code} value={code}>{label}</option>
              ))}
            </optgroup>
          ))}
          <option value={customOption}>Outro código ou prefixo</option>
        </select>
      </Field>
      <Field id="aud-from" label="Data inicial">
        <input type="date" id="aud-from" value={draft.from} max={draft.to || undefined}
          onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
      </Field>
      <Field id="aud-to" label="Data final">
        <input type="date" id="aud-to" value={draft.to} min={draft.from || undefined}
          onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
      </Field>
      {type === customOption && (
        <Field id="aud-action" label="Código ou prefixo do evento">
          <input id="aud-action" type="search" maxLength={120} required pattern=".*\S.*"
            value={code} placeholder="Ex.: admin." onChange={(event) => setCode(event.target.value)} />
        </Field>
      )}
      <details ref={identifiers} className="audit-id-filters"
        onInvalidCapture={() => { if (identifiers.current) identifiers.current.open = true; }}
        open={Boolean(filters.actorId || filters.institutionId) || undefined}>
        <summary>Filtrar por autor ou instituição</summary>
        <div>
          <Field id="aud-actor" label="ID do autor">
            <input id="aud-actor" value={draft.actorId} pattern={uuidPattern} title="Informe o UUID completo do autor"
              onChange={(e) => setDraft({ ...draft, actorId: e.target.value.trim() })} />
          </Field>
          <Field id="aud-inst" label="ID da instituição">
            <input id="aud-inst" value={draft.institutionId} pattern={uuidPattern} title="Informe o UUID completo da instituição"
              onChange={(e) => setDraft({ ...draft, institutionId: e.target.value.trim() })} />
          </Field>
        </div>
      </details>
      <button className="button" type="submit">
        <Search size={16} aria-hidden="true" /> Filtrar
      </button>
    </form>
  );
}

export function AppliedFilters({ filters, reset }: { filters: AuditFilters; reset: () => void }) {
  const dateLabel = (day: string) => day.split('-').reverse().join('/');
  const labels = [
    filters.action && auditFilterLabel(filters.action),
    filters.from && 'De ' + dateLabel(filters.from), filters.to && 'Até ' + dateLabel(filters.to),
    filters.actorId && 'Autor · ' + filters.actorId,
    filters.institutionId && 'Instituição · ' + filters.institutionId,
  ].filter(Boolean);
  return (
    <div className="audit-applied">
      <p>Filtro aplicado <strong>{labels.join(' · ')}</strong></p>
      <button type="button" className="admin-text-link" onClick={reset}>Limpar filtros</button>
    </div>
  );
}
