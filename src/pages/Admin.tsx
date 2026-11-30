import { useCallback, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, LibraryBig } from 'lucide-react';
import {
  listAdminAuditEvents,
  listAdminInstitutions,
  listAdminMaterials,
  listAdminReservations,
  listAdminUsers,
  type AdminAuditEvent,
  type AdminInstitution,
} from '../data/admin';
import { ReadState, useRead } from './adminShared';
import { auditAction } from './auditActions';
import './admin.css';

const dateTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
});

interface DashboardData {
  pending: { items: AdminInstitution[]; total: number };
  activeInstitutions: number;
  students: number;
  materials: number;
  delivered: number;
  events: AdminAuditEvent[];
}

export function AdminDashboardPage() {
  const { result, refresh } = useRead(
    useCallback(async (signal: AbortSignal): Promise<DashboardData> => {
      const [pending, active, students, materials, delivered, events] =
        await Promise.all([
          listAdminInstitutions({ status: 'PENDING', pageSize: 5 }, signal),
          listAdminInstitutions(
            { status: 'APPROVED', isActive: true, pageSize: 1 },
            signal,
          ),
          listAdminUsers({ role: 'STUDENT', pageSize: 1 }, signal),
          listAdminMaterials({ status: 'AVAILABLE', pageSize: 1 }, signal),
          listAdminReservations({ status: 'COMPLETED', pageSize: 1 }, signal),
          listAdminAuditEvents({ pageSize: 8 }, signal),
        ]);
      return {
        pending,
        activeInstitutions: active.total,
        students: students.total,
        materials: materials.total,
        delivered: delivered.total,
        events: events.items,
      };
    }, []),
  );
  useEffect(() => {
    document.title = 'Administração | RePassa';
  }, []);

  return (
    <section className="frame admin-page" aria-labelledby="admin-titulo">
      <header className="admin-heading">
        <div>
          <p className="eyebrow">Administração</p>
          <h1 id="admin-titulo">Visão <em>geral</em></h1>
        </div>
        <Link className="button" to="/instituicoes/nova">
          Cadastrar instituição <ArrowUpRight size={15} aria-hidden="true" />
        </Link>
      </header>
      <ReadState result={result} refresh={refresh}>
        {(data) => (
          <>
            <div className="admin-overview">
              <section className="admin-queue" aria-labelledby="queue-heading">
                <div className="admin-queue-label">
                  <LibraryBig size={22} aria-hidden="true" />
                  <h2 id="queue-heading">Aprovações pendentes</h2>
                </div>
                <p className="admin-queue-count">{data.pending.total}</p>
                <p className="admin-queue-summary">
                  {data.pending.total === 0
                    ? 'Nenhuma instituição aguarda análise.'
                    : data.pending.total === 1
                      ? 'Uma instituição aguarda análise.'
                      : `${data.pending.total} instituições aguardam análise.`}
                </p>
                {data.pending.items.length > 0 && (
                  <p className="admin-queue-names">
                    {data.pending.items.map((item) => item.name).join(' · ')}
                    {data.pending.total > data.pending.items.length && '…'}
                  </p>
                )}
                <Link className="admin-queue-link" to="/admin/instituicoes?status=PENDING">
                  {data.pending.total > 0 ? 'Revisar cadastros pendentes' : 'Consultar fila de aprovação'}
                  <ArrowRight size={17} aria-hidden="true" />
                </Link>
              </section>
              <dl className="admin-metrics">
                <div><dt>Instituições ativas</dt><dd>{data.activeInstitutions}</dd></div>
                <div><dt>Estudantes</dt><dd>{data.students}</dd></div>
                <div><dt>Materiais disponíveis</dt><dd>{data.materials}</dd></div>
                <div><dt>Retiradas concluídas</dt><dd>{data.delivered}</dd></div>
              </dl>
            </div>
            <section className="admin-section" aria-labelledby="admin-atividade">
              <header className="admin-section-head">
                <h2 id="admin-atividade">Atividade recente</h2>
                <Link className="admin-text-link" to="/admin/auditoria">
                  Ver histórico completo de auditoria <ArrowUpRight size={15} aria-hidden="true" />
                </Link>
              </header>
              {data.events.length === 0 ? (
                <p className="inst-message">
                  Nenhum evento administrativo registrado ainda.
                </p>
              ) : (
                <div className="admin-table-wrap">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th scope="col">Evento</th>
                        <th scope="col">Data</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.events.map((event) => (
                        <tr key={event.id}>
                          <td data-label="Evento">
                            <span className="admin-cell-main">
                              {auditAction(event.action).label}
                            </span>
                          </td>
                          <td data-label="Data">
                            {dateTime.format(new Date(event.createdAt))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </ReadState>
    </section>
  );
}
