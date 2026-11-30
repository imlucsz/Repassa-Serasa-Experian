import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2 } from 'lucide-react';
import { registerInstitution } from '../data/admin';
import { useAuthUser } from '../data/auth';
import { OperationError } from '../data/operations';
import { messageFor } from './adminShared';
import { InstitutionProfileFields, readInstitutionProfile, useLogoUpload, type LogoChange } from './InstitutionProfileFields';
import './admin.css';

export function RegisterInstitutionPage() {
  const user = useAuthUser();
  const [name, setName] = useState('');
  const [logo, setLogo] = useState<LogoChange>({ kind: 'keep' });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [done, setDone] = useState(false);
  const flight = useRef<AbortController>(null);
  const uploadLogo = useLogoUpload();
  useEffect(() => {
    document.title = 'Cadastrar instituição | RePassa';
    return () => flight.current?.abort();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (flight.current) return;
    const profile = readInstitutionProfile(event.currentTarget);
    const controller = new AbortController();
    flight.current = controller;
    setPending(true);
    setError('');
    setErrors({});
    try {
      const logoUploadId = logo.kind === 'replace' ? await uploadLogo(logo.file, controller.signal) : undefined;
      await registerInstitution({ ...profile, displayName: profile.displayName || undefined, logoUploadId },
        controller.signal);
      if (controller.signal.aborted) return;
      setName(profile.name);
      setDone(true);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof OperationError) setErrors(failure.fieldErrors ?? {});
      setError(
        failure &&
          typeof failure === 'object' &&
          'status' in failure &&
          failure.status === 409
          ? 'Já existe um cadastro com este nome e endereço aguardando análise ou aprovado.'
          : messageFor(failure),
      );
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <section className="frame admin-page admin-registration" aria-labelledby="reg-titulo">
      <header className="admin-heading">
        <div>
          <p className="eyebrow">Instituições parceiras</p>
          <h1 id="reg-titulo">Cadastrar <em>instituição</em></h1>
        </div>
        <p>
          Escolas, bibliotecas e projetos podem se cadastrar como ponto de
          entrega. A administração analisa cada pedido antes da publicação.
        </p>
      </header>
      {done ? (
        <div className="inst-notice" role="status">
          <p>
            <CheckCircle2
              size={18}
              aria-hidden="true"
              style={{ verticalAlign: '-3px', marginRight: 8 }}
            />
            <strong>Cadastro enviado para análise.</strong> Assim que a equipe
            do RePassa aprovar, {name || 'a instituição'} passa a aparecer como
            ponto de entrega e os membros poderão ser vinculados.
          </p>
          <p style={{ marginTop: 12 }}>
            {user?.role === 'ADMIN' ? (
              <Link to="/admin/instituicoes?status=PENDING">
                Ver instituições pendentes
              </Link>
            ) : (
              <Link to="/catalogo">Voltar ao catálogo</Link>
            )}
          </p>
        </div>
      ) : (
        <form className="admin-registration-form" onSubmit={submit} noValidate={false}>
          <fieldset className="institution-profile-fields" disabled={pending}>
            <InstitutionProfileFields logo={logo} changeLogo={setLogo} errors={errors} />
          </fieldset>
          {error && (
            <p className="admin-inline-error" role="alert">
              {error}
            </p>
          )}
          <div className="admin-actions">
            <button className="button primary" type="submit" disabled={pending}>
              {pending ? 'Enviando…' : 'Enviar para análise'}
            </button>
            <Link className="button" to={user?.role === 'ADMIN' ? '/admin' : '/catalogo'}>
              Cancelar
            </Link>
          </div>
        </form>
      )}
    </section>
  );
}
