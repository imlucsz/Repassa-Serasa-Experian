import { useEffect, useRef, useState, type FormEvent } from 'react';
import { editAdminInstitution, findAdminInstitution, type AdminInstitution, type InstitutionProfileEdit } from '../data/admin';
import { OperationError } from '../data/operations';
import { messageFor } from './adminShared';
import { InstitutionProfileFields, readInstitutionProfile, useLogoUpload, type LogoChange } from './InstitutionProfileFields';

export function InstitutionProfileDialog({ institution, close, saved }: {
  institution: AdminInstitution;
  close: () => void;
  saved: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef<AbortController>(null);
  const [logo, setLogo] = useState<LogoChange>({ kind: 'keep' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [conflict, setConflict] = useState(false);
  const [current, setCurrent] = useState(institution);
  const [canRetry, setCanRetry] = useState(true);
  const uploadLogo = useLogoUpload();

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      flight.current?.abort();
      node.close();
    };
  }, []);

  function dismiss() {
    dialog.current?.close();
    close();
  }

  async function readCurrent(signal: AbortSignal) {
    const updated = await findAdminInstitution(institution.id, signal);
    if (!updated) throw new OperationError(404, 'Instituição indisponível.');
    setCurrent(updated);
    setCanRetry(true);
    return updated;
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (flight.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    flight.current = controller;
    setBusy(true);
    setError('');
    setErrors({});
    try {
      await action(signal);
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof OperationError) setErrors(failure.fieldErrors ?? {});
      setError(messageFor(failure));
    } finally {
      flight.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canRetry) return;
    const profile = readInstitutionProfile(event.currentTarget);
    const changes: InstitutionProfileEdit = {};
    for (const field of ['name', 'publicAddress', 'pickupInstructions'] as const) {
      if (profile[field] !== institution[field]) changes[field] = profile[field];
    }
    if (profile.displayName !== (institution.displayName ?? ''))
      changes.displayName = profile.displayName || null;
    if (logo.kind === 'remove') changes.logoUploadId = null;
    if (logo.kind !== 'replace' && !Object.keys(changes).length) {
      setError('Nenhuma alteração para salvar.');
      return;
    }

    void run(async (signal) => {
      if (logo.kind === 'replace') changes.logoUploadId = await uploadLogo(logo.file, signal);
      try {
        await editAdminInstitution(current, changes, signal);
      } catch (failure) {
        if (!(failure instanceof OperationError) || failure.status !== 409 || signal.aborted) throw failure;
        setConflict(true);
        setCanRetry(false);
        const latest = await readCurrent(signal);
        if (latest.updatedAt === current.updatedAt) {
          setConflict(false);
          setError('Já existe um cadastro com este nome e endereço.');
        }
        return;
      }
      if (!signal.aborted) {
        dialog.current?.close();
        saved();
      }
    });
  }

  return (
    <dialog className="institution-edit-dialog" ref={dialog} aria-labelledby="institution-profile-title"
      onCancel={event => { event.preventDefault(); if (!busy) dismiss(); }}>
      <form className="institution-edit-form" onSubmit={submit}>
        <h2 id="institution-profile-title">Editar perfil da instituição</h2>
        {conflict && (
          <div className="institution-edit-conflict">
            <p role="alert">O servidor não aceitou a versão ou os dados enviados. Seu rascunho foi mantido.</p>
            {canRetry ? (
              <>
                <h3>Dados atuais da instituição</h3>
                <dl>
                  <div><dt>Nome</dt><dd>{current.name}</dd></div>
                  <div><dt>Nome no carrossel</dt><dd>{current.displayName || current.name}</dd></div>
                  <div><dt>Endereço</dt><dd>{current.publicAddress}</dd></div>
                  <div><dt>Retirada</dt><dd>{current.pickupInstructions}</dd></div>
                  <div><dt>Logo</dt><dd>{current.logoUrl ? 'Imagem cadastrada' : 'Sem imagem'}</dd></div>
                </dl>
                <p>Confira os dados atuais antes de salvar novamente.</p>
              </>
            ) : (
              <button className="button" type="button" disabled={busy}
                onClick={() => void run(async signal => { await readCurrent(signal); })}>Consultar dados atuais</button>
            )}
          </div>
        )}
        <fieldset className="institution-profile-fields" disabled={busy}>
          <InstitutionProfileFields institution={institution} logo={logo} changeLogo={setLogo} errors={errors} />
        </fieldset>
        {error && <p className="admin-inline-error" role="alert">{error}</p>}
        <div className="admin-actions">
          <button className="button" type="button" disabled={busy} onClick={dismiss}>Cancelar</button>
          <button className="button primary" type="submit" disabled={busy || !canRetry}>
            {busy ? 'Aguarde…' : conflict ? 'Salvar rascunho revisado' : 'Salvar alterações'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
