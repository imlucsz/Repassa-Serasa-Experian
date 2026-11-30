import { useEffect, useState } from 'react';
import { authenticatedFetch } from '../data/auth';
import './institution-mark.css';

type MarkProps = { name: string; src?: string | null; deferred?: boolean };

export function InstitutionMark(props: MarkProps) {
  return <Mark key={props.src} {...props} />;
}

function Mark({ name, src, deferred }: MarkProps) {
  const [failed, setFailed] = useState(false);
  const initials = name.trim().split(/\s+/u).slice(0, 2)
    .map(word => Array.from(word)[0]).join('').toLocaleUpperCase('pt-BR');

  return (
    <span className="institution-mark" aria-hidden="true">
      {src && !failed
        ? <img src={src} alt="" loading={deferred ? 'lazy' : 'eager'} decoding="async" width={88} height={88}
            onError={() => setFailed(true)} />
        : initials}
    </span>
  );
}

export function ProtectedInstitutionMark({ name, source }: { name: string; source?: string | null }) {
  const [photo, setPhoto] = useState<{ source: string; url: string }>();
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    let url: string | undefined;

    async function load(path: string) {
      try {
        const response = await authenticatedFetch(path, { signal: controller.signal });
        if (!response.ok) return;
        const blob = await response.blob();
        if (controller.signal.aborted || !blob.type.startsWith('image/')) return;
        url = URL.createObjectURL(blob);
        setPhoto({ source: path, url });
      } catch {
        // A private or unavailable mark leaves the monogram visible.
      }
    }

    void load(source);
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [source]);

  return <InstitutionMark name={name} src={photo?.source === source ? photo?.url : undefined} />;
}
