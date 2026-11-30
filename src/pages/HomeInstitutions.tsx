import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { InstitutionMark } from '../components/InstitutionMark';
import { listInstitutions, type Institution } from '../data/catalog';
import './home-institutions.css';

type Directory =
  | { state: 'loading' | 'error' }
  | { state: 'ready'; institutions: Institution[] };

function InstitutionCarousel({ institutions }: { institutions: Institution[] }) {
  const [active, setActive] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const multiple = institutions.length > 1;
  const current = institutions[active];
  const currentName = current.displayName || current.name;

  function show(index: number) {
    if (index < 0 || index >= institutions.length || !track.current) return;
    track.current.scrollTo({ left: index * track.current.clientWidth, behavior: 'instant' });
    setActive(index);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const targets: Record<string, number> = {
      ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: institutions.length - 1,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    show(targets[event.key]);
  }

  return (
    <div className="home-points-directory">
      <div
        className="home-points-track"
        ref={track}
        role={multiple ? 'group' : undefined}
        aria-label={multiple ? 'Instituições cadastradas' : undefined}
        aria-roledescription={multiple ? 'carrossel' : undefined}
        tabIndex={multiple ? 0 : undefined}
        onKeyDown={multiple ? navigate : undefined}
        onScroll={multiple ? ({ currentTarget }) => {
          const index = Math.round(currentTarget.scrollLeft / currentTarget.clientWidth);
          setActive(Math.min(institutions.length - 1, Math.max(0, index)));
        } : undefined}
      >
        {institutions.map((institution, index) => {
          const name = institution.displayName || institution.name;
          return (
            <div className="home-point" aria-hidden={index !== active} key={institution.id}>
              <InstitutionMark name={name} src={index === active ? institution.logoUrl : undefined} deferred />
              <h4>{name}</h4>
            </div>
          );
        })}
      </div>
      <div className="home-points-footer">
        <Link
          to={'/catalogo?institutionId=' + encodeURIComponent(current.id)}
          className="cine-text-link cine-text-link-light"
          aria-label={'Ver materiais desta instituição: ' + currentName}
        >
          Ver materiais desta instituição <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
        {multiple && (
          <div className="home-points-controls">
            <span role="status" aria-atomic="true">
              <span className="home-points-reader">{currentName}, </span>
              {active + 1} de {institutions.length}
            </span>
            <button type="button" aria-label="Instituição anterior" aria-disabled={active === 0} onClick={() => show(active - 1)}>
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
            <button type="button" aria-label="Próxima instituição" aria-disabled={active === institutions.length - 1} onClick={() => show(active + 1)}>
              <ArrowRight size={18} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function HomeInstitutions() {
  const section = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const [directory, setDirectory] = useState<Directory>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    function load() {
      listInstitutions(request.signal).then(
        (institutions) => {
          if (!request.signal.aborted) setDirectory({ state: 'ready', institutions });
        },
        () => {
          if (!request.signal.aborted) setDirectory({ state: 'error' });
        },
      );
    }

    let observer: IntersectionObserver | undefined;
    if (attempt > 0 || !window.IntersectionObserver || !section.current) {
      load();
    } else {
      observer = new IntersectionObserver(([entry]) => {
        if (!entry.isIntersecting) return;
        observer?.disconnect();
        load();
      }, { rootMargin: '320px 0px' });
      observer.observe(section.current);
    }
    return () => {
      observer?.disconnect();
      request.abort();
    };
  }, [attempt]);

  return (
    <section className="frame home-points" ref={section} aria-labelledby="home-points-title">
      <h3 id="home-points-title" ref={heading} tabIndex={-1}>Quem são nossos parceiros?</h3>
      {directory.state === 'loading' && <p role="status">Consultando instituições…</p>}
      {directory.state === 'error' && (
        <div>
          <p role="status">Não foi possível consultar as instituições.</p>
          <button className="cine-text-link home-points-retry" type="button" onClick={() => {
            heading.current?.focus();
            setDirectory({ state: 'loading' });
            setAttempt((value) => value + 1);
          }}>Tentar novamente</button>
        </div>
      )}
      {directory.state === 'ready' && (directory.institutions.length > 0
        ? <InstitutionCarousel institutions={directory.institutions} />
        : <p role="status">Nenhuma instituição parceira disponível no momento.</p>
      )}
    </section>
  );
}
