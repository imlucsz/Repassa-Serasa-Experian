import { useEffect, useRef, useState } from 'react';
import { authenticatedFetch, useAuthUser } from '../data/auth';
import type { Material } from '../data/catalog';
import { MaterialCover } from './MaterialCover';

type ImageMaterial = Pick<
  Material,
  'id' | 'title' | 'description' | 'category' | 'imageUrl'
>;

/**
 * Staff-only material photo. Pending uploads require an Authorization header,
 * so they cannot be loaded through a plain img src; fetch then use an object URL.
 * The generated cover remains the non-photo/loading/error fallback.
 */
type Props = {
  material: ImageMaterial;
  className?: string;
  deferred?: boolean;
};

async function fetchPhoto(source: string, signal: AbortSignal) {
  const response = await authenticatedFetch(source, { signal });
  if (!response.ok) return null;
  const blob = await response.blob();
  return !signal.aborted && blob.type.startsWith('image/')
    ? URL.createObjectURL(blob)
    : null;
}

// A visible row and its receipt dialog can display the same photo. The last
// view releases the URL and the next mount must authorize a fresh request.
type LivePhoto = {
  views: number;
  controller: AbortController;
  url: Promise<string | null>;
};
const livePhotos = new Map<string, LivePhoto>();

function acquirePhoto(key: string, source: string) {
  let photo = livePhotos.get(key);
  if (!photo) {
    const controller = new AbortController();
    photo = { views: 0, controller, url: fetchPhoto(source, controller.signal).catch(() => null) };
    livePhotos.set(key, photo);
  }
  const entry = photo;
  entry.views++;
  return {
    url: entry.url,
    release() {
      if (--entry.views > 0) return;
      livePhotos.delete(key);
      entry.controller.abort();
      void entry.url.then(url => { if (url) URL.revokeObjectURL(url); });
    },
  };
}

export function ProtectedMaterialImage(props: Props) {
  const user = useAuthUser();
  const source = user ? props.material.imageUrl : null;
  const identity = JSON.stringify([user?.id, user?.role, props.material.id, source]);
  return (
    <Photo
      key={identity}
      identity={identity}
      {...props}
      source={source}
    />
  );
}

function Photo({ material, source, identity, className = '', deferred = false }: Props & {
  source: string | null;
  identity: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!source || !container.current) return;
    let mounted = true;
    let release: (() => void) | undefined;
    function load(url: string) {
      if (!mounted || release) return;
      const photo = acquirePhoto(identity, url);
      release = photo.release;
      void photo.url.then(value => { if (mounted) setPhotoUrl(value); });
    }

    let observer: IntersectionObserver | undefined;
    if (deferred && window.IntersectionObserver) {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer?.disconnect();
          load(source);
        }
      }, { rootMargin: '160px 0px' });
      observer.observe(container.current);
    } else {
      load(source);
    }
    return () => {
      mounted = false;
      observer?.disconnect();
      release?.();
    };
  }, [source, identity, deferred]);

  return (
    <div ref={container} className={'protected-material-image ' + className}>
      {photoUrl ? (
        <img src={photoUrl} alt={'Foto de ' + material.title} decoding="async" onError={() => setPhotoUrl(null)} />
      ) : (
        <MaterialCover material={material} showPhoto={false} />
      )}
    </div>
  );
}
