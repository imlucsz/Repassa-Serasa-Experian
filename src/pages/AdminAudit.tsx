import { useCallback, useEffect, useMemo } from 'react';
import { ChevronDown } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { listAdminAuditEvents, reservationStatusLabels, roleLabels, type AdminAuditEvent } from '../data/admin';
import { categoryLabels, conditionLabels } from '../data/contract';
import { AppliedFilters, AuditFilter, dayBound, readAuditFilters, validAuditFilters, type AuditFilters } from './AuditFilter';
import { auditAction } from './auditActions';
import { Pager, ReadState, useRead } from './adminShared';
import './admin.css';
import './audit.css';

const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
const fieldLabels = { title: 'Título', description: 'Descrição', category: 'Categoria', condition: 'Condição' };

function changeText(field: keyof typeof fieldLabels, value: string) {
  if (field === 'category' && Object.hasOwn(categoryLabels, value)) return categoryLabels[value as keyof typeof categoryLabels];
  if (field === 'condition' && Object.hasOwn(conditionLabels, value)) return conditionLabels[value as keyof typeof conditionLabels];
  return value || 'Em branco';
}

function AuditRow({ event }: { event: AdminAuditEvent }) {
  const { label, icon: Icon } = auditAction(event.action);
  const context = [
    event.institutionName || (event.institutionId && 'Instituição indisponível'),
    event.materialTitle || (event.materialId && 'Material indisponível'),
    event.reservationStatus ? 'Reserva · ' + reservationStatusLabels[event.reservationStatus]
      : event.reservationId && 'Reserva indisponível',
  ].filter(Boolean);
  return (
    <tr>
      <td data-label="Evento">
        <details className="audit-details">
          <summary>
            <Icon className="audit-icon" size={20} aria-hidden="true" />
            <span>{label}</span>
            <ChevronDown className="audit-chevron" size={16} aria-hidden="true" />
          </summary>
          {event.changes.length > 0 && (
            <ul className="audit-changes" aria-label="Alterações registradas">
              {event.changes.map(({ field, before, after }) => (
                <li key={field}>
                  <strong>{fieldLabels[field]}</strong>
                  <dl>
                    <div><dt>Antes</dt><dd>{changeText(field, before)}</dd></div>
                    <div><dt>Depois</dt><dd>{changeText(field, after)}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          )}
          <dl>
            {event.facts.expiresAt && (
              <div><dt>Prazo registrado da reserva</dt><dd><time dateTime={event.facts.expiresAt}>{dateTime.format(new Date(event.facts.expiresAt))}</time></dd></div>
            )}
            {event.facts.role && <div><dt>Função atribuída</dt><dd>{roleLabels[event.facts.role]}</dd></div>}
            {event.facts.targetUserId && <div><dt>ID do usuário alterado</dt><dd>{event.facts.targetUserId}</dd></div>}
            <div><dt>Código do evento</dt><dd>{event.action}</dd></div>
            {event.actorId && <div><dt>ID do autor</dt><dd>{event.actorId}</dd></div>}
            {event.institutionId && <div><dt>ID da instituição</dt><dd>{event.institutionId}</dd></div>}
            {event.materialId && <div><dt>ID do material</dt><dd>{event.materialId}</dd></div>}
            {event.reservationId && <div><dt>ID da reserva</dt><dd>{event.reservationId}</dd></div>}
          </dl>
        </details>
      </td>
      <td data-label="Autor">{event.actorName ?? (event.actorId ? 'Autor indisponível' : 'Sem autor registrado')}</td>
      <td data-label="Contexto">{context.length ? context.map((name, i) => <span className="audit-context" key={i}>{name}</span>) : 'Sem vínculo registrado'}</td>
      <td data-label="Data"><time dateTime={event.createdAt}>{dateTime.format(new Date(event.createdAt))}</time></td>
    </tr>
  );
}

function AuditResults({ filters, page, onPage }: {
  filters: AuditFilters; page: number; onPage: (page: number) => void;
}) {
  const { result, refresh } = useRead(useCallback((signal) => listAdminAuditEvents({
    action: filters.action || undefined,
    actorId: filters.actorId || undefined, institutionId: filters.institutionId || undefined,
    from: dayBound(filters.from), to: dayBound(filters.to, true), page, pageSize: 15,
  }, signal), [filters, page]));
  return (
    <ReadState result={result} refresh={refresh}>
      {(data) => data.items.length ? (
        <>
          <p className="inst-total" role="status">
            {data.total} {data.total === 1 ? 'evento encontrado' : 'eventos encontrados'}
          </p>
          <div className="admin-table-wrap">
            <table className="admin-table audit-table" aria-label="Eventos registrados">
              <thead>
                <tr><th scope="col">Evento</th><th scope="col">Autor</th><th scope="col">Contexto</th><th scope="col">Data</th></tr>
              </thead>
              <tbody>{data.items.map((event) => <AuditRow key={event.id} event={event} />)}</tbody>
            </table>
          </div>
          <p className="audit-directory-note">Nomes, títulos e situação da reserva refletem o cadastro atual.</p>
          <Pager page={data.page} pageSize={data.pageSize} total={data.total} busy={false} onPage={onPage} />
        </>
      ) : (
        <div className="inst-message">
          <p role="status">
            {page > 1 ? 'Nenhum evento nesta página.' : Object.values(filters).some(Boolean) ? 'Nenhum evento encontrado com este filtro.' : 'Nenhum evento registrado.'}
          </p>
          {page > 1 && <button type="button" className="button" onClick={() => onPage(1)}>Voltar à primeira página</button>}
        </div>
      )}
    </ReadState>
  );
}

export function AdminAuditPage() {
  const [params, setParams] = useSearchParams();
  const filters = useMemo(() => readAuditFilters(params), [params]);
  const page = Math.max(1, Number.parseInt(params.get('page') ?? '', 10) || 1);

  useEffect(() => { document.title = 'Auditoria | RePassa'; }, []);

  function update(value: AuditFilters, nextPage = 1) {
    const next = new URLSearchParams();
    for (const [field, content] of Object.entries(value)) {
      if (content) next.set(field === 'action' ? 'acao' : field, content);
    }
    if (nextPage > 1) next.set('page', String(nextPage));
    setParams(next);
  }

  return (
    <section className="frame admin-page" aria-labelledby="aud-titulo">
      <header className="admin-heading">
        <div>
          <p className="eyebrow">Administração</p>
          <h1 id="aud-titulo">Histórico de auditoria</h1>
        </div>
      </header>
      <AuditFilter key={params.toString()} filters={filters} apply={update} />
      {Object.values(filters).some(Boolean) && <AppliedFilters filters={filters} reset={() => setParams({})} />}
      {validAuditFilters(filters)
        ? <AuditResults filters={filters} page={page} onPage={(next) => update(filters, next)} />
        : <p role="alert" className="inst-message">Revise o período e os identificadores dos filtros.</p>}
    </section>
  );
}
