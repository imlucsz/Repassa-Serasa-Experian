import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Pause, Play } from 'lucide-react';
import { Link } from 'react-router-dom';
import { InstitutionMark } from '../components/InstitutionMark';
import { listInstitutions, type Institution } from '../data/catalog';
import './home-institutions.css';

type Directory =
  | { state: 'loading' | 'error' }
  | { state: 'ready'; institutions: Institution[] };

const rotationDelay = 6_000;
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';

function InstitutionCarousel({ institutions }: { institutions: Institution[] }) {
  const [active, setActive] = useState(0);
  const [rotationEnabled, setRotationEnabled] = useState(
    () => !window.matchMedia(reducedMotionQuery).matches,
  );
  const [inView, setInView] = useState(() => !window.IntersectionObserver);
  const [tabVisible, setTabVisible] = useState(() => !document.hidden);
  const [hovered, setHovered] = useState(false);
  const track = useRef<HTMLDivElement>(null);
  const rotationControl = useRef<HTMLButtonElement>(null);
  const count = institutions.length;
  const multiple = count > 1;
  const rotating = multiple && rotationEnabled && inView && tabVisible && !hovered;
  const current = institutions[active];
  const currentName = current.displayName || current.name;

  const show = useCallback((index: number) => {
    const viewport = track.current;
    if (index < 0 || index >= count || !viewport?.clientWidth) return;
    viewport.scrollTo({ left: index * viewport.clientWidth, behavior: 'instant' });
    setActive(index);
  }, [count]);

  useEffect(() => {
    if (!multiple) return;
    const media = window.matchMedia(reducedMotionQuery);
    const onMotionChange = (event: MediaQueryListEvent) => {
      if (event.matches) setRotationEnabled(false);
    };
    const onVisibility = () => setTabVisible(!document.hidden);
    media.addEventListener('change', onMotionChange);
    document.addEventListener('visibilitychange', onVisibility);
    const observer = window.IntersectionObserver && track.current
      ? new IntersectionObserver(([entry]) => setInView(entry.intersectionRatio >= .5), { threshold: .5 })
      : null;
    if (observer && track.current) observer.observe(track.current);

    return () => {
      observer?.disconnect();
      media.removeEventListener('change', onMotionChange);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [multiple]);

  useEffect(() => {
    if (!rotating) return;
    const timer = window.setTimeout(() => show((active + 1) % count), rotationDelay);
    return () => window.clearTimeout(timer);
  }, [active, count, rotating, show]);

  function manualShow(index: number) {
    setRotationEnabled(false);
    show(index);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const targets: Record<string, number> = {
      ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: institutions.length - 1,
    };
    if (!Object.hasOwn(targets, event.key)) return;
    event.preventDefault();
    manualShow(targets[event.key]);
  }

  return (
    <div
      className="home-points-directory"
      onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(true); }}
      onPointerLeave={event => { if (event.pointerType === 'mouse') setHovered(false); }}
      onFocusCapture={event => {
        const control = rotationControl.current;
        const byPointer = control?.isSameNode(event.target) && !control.matches(':focus-visible');
        if (!byPointer && !event.currentTarget.contains(event.relatedTarget)) setRotationEnabled(false);
      }}
    >
      {multiple && (
        <div className="home-points-controls">
          <button type="button" ref={rotationControl}
            aria-label={rotationEnabled ? 'Pausar rotação automática' : 'Iniciar rotação automática'}
            onClick={() => setRotationEnabled(enabled => !enabled)}>
            {rotationEnabled ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
          </button>
          <span role="status" aria-live={rotationEnabled ? 'off' : 'polite'} aria-atomic="true">
            <span className="home-points-reader">{currentName}, </span>
            {active + 1} de {count}
          </span>
          <button type="button" aria-label="Instituição anterior" aria-disabled={active === 0}
            onClick={() => manualShow(active - 1)}>
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
          <button type="button" aria-label="Próxima instituição" aria-disabled={active === count - 1}
            onClick={() => manualShow(active + 1)}>
            <ArrowRight size={18} aria-hidden="true" />
          </button>
        </div>
      )}
      <div
        className="home-points-track"
        data-autoplay={multiple && rotationEnabled || undefined}
        ref={track}
        role={multiple ? 'group' : undefined}
        aria-label={multiple ? 'Instituições cadastradas' : undefined}
        aria-roledescription={multiple ? 'carrossel' : undefined}
        tabIndex={multiple ? 0 : undefined}
        onKeyDown={multiple ? navigate : undefined}
        onPointerDown={multiple ? () => setRotationEnabled(false) : undefined}
        onWheel={multiple ? event => {
          if (event.deltaX !== 0 || event.shiftKey) setRotationEnabled(false);
        } : undefined}
        onScroll={multiple ? ({ currentTarget }) => {
          if (!currentTarget.clientWidth) return;
          const index = Math.round(currentTarget.scrollLeft / currentTarget.clientWidth);
          setActive(Math.min(count - 1, Math.max(0, index)));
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
