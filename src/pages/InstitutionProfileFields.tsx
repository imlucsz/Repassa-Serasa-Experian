import { useEffect, useId, useRef, useState } from 'react';
import { InstitutionMark, ProtectedInstitutionMark } from '../components/InstitutionMark';
import type { Institution } from '../data/catalog';
import { upload } from '../data/operations';
import { Field } from '../ui/Field';
import './institution-profile.css';

const logoTypes = ['image/jpeg', 'image/png', 'image/webp'];
const maxLogoSize = 5 * 1024 * 1024;

export function readInstitutionProfile(form: HTMLFormElement) {
  const data = new FormData(form);
  return {
    name: String(data.get('name') ?? '').trim(),
    displayName: String(data.get('displayName') ?? '').trim(),
    publicAddress: String(data.get('publicAddress') ?? '').trim(),
    pickupInstructions: String(data.get('pickupInstructions') ?? '').trim(),
  };
}

export function useLogoUpload() {
  const previous = useRef<{ file: File; id: string }>(null);
  return async (file: File, signal: AbortSignal) => {
    if (previous.current?.file === file) return previous.current.id;
    const id = await upload(file, signal);
    previous.current = { file, id };
    return id;
  };
}

export type LogoChange = { kind: 'keep' } | { kind: 'remove' } | { kind: 'replace'; file: File };

export function InstitutionProfileFields({ institution, logo, changeLogo, errors = {} }: {
  institution?: Institution;
  logo: LogoChange;
  changeLogo: (change: LogoChange) => void;
  errors?: Record<string, string[]>;
}) {
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const inputLogo = logo.kind === 'replace' ? logo.file : null;
  const [preview, setPreview] = useState<{ file: File; src: string }>();
  const [fileError, setFileError] = useState('');
  const [name, setName] = useState(institution?.displayName || institution?.name || 'Instituição');

  useEffect(() => {
    if (!inputLogo) return;
    const src = URL.createObjectURL(inputLogo);
    setPreview({ file: inputLogo, src });
    return () => URL.revokeObjectURL(src);
  }, [inputLogo]);

  function fieldProps(field: string) {
    return {
      id: id + '-' + field,
      name: field,
      'aria-invalid': errors[field]?.[0] ? true : undefined,
      'aria-describedby': errors[field]?.[0] ? id + '-' + field + '-error' : undefined,
    };
  }

  function fieldError(field: string) {
    const error = errors[field]?.[0];
    return error && <small className="admin-inline-error" id={id + '-' + field + '-error'}>{error}</small>;
  }

  function selectLogo(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file) return;
    const message = logoTypes.includes(file.type) && file.size > 0 && file.size <= maxLogoSize
      ? '' : 'Selecione um arquivo JPG, PNG ou WebP de até 5 MB.';
    setFileError(message);
    input.setCustomValidity(message);
    changeLogo(message ? { kind: 'keep' } : { kind: 'replace', file });
  }

  function clearLogo(next: LogoChange) {
    if (fileInput.current) {
      fileInput.current.value = '';
      fileInput.current.setCustomValidity('');
    }
    setFileError('');
    changeLogo(next);
  }

  return (
    <>
      <Field id={id + '-name'} label="Nome da instituição">
        <input {...fieldProps('name')} required minLength={3} maxLength={120}
          defaultValue={institution?.name} autoComplete="organization"
          onChange={event => setName(event.target.value || 'Instituição')} />
        {fieldError('name')}
      </Field>
      <Field id={id + '-displayName'} label="Nome no carrossel (opcional)">
        <input {...fieldProps('displayName')} minLength={3} maxLength={60}
          defaultValue={institution?.displayName ?? ''} />
        {fieldError('displayName')}
      </Field>
      <Field id={id + '-publicAddress'} label="Endereço público">
        <input {...fieldProps('publicAddress')} required minLength={5} maxLength={240}
          defaultValue={institution?.publicAddress} autoComplete="street-address"
          placeholder="Rua, número, bairro — cidade" />
        {fieldError('publicAddress')}
      </Field>
      <Field id={id + '-pickupInstructions'} label="Instruções de retirada">
        <textarea {...fieldProps('pickupInstructions')} required minLength={5} maxLength={500}
          rows={3} defaultValue={institution?.pickupInstructions} />
        {fieldError('pickupInstructions')}
      </Field>
      <div className="institution-logo-field">
        {logo.kind === 'keep' && institution?.logoUrl
          ? <ProtectedInstitutionMark name={name} source={institution.logoUrl} />
          : <InstitutionMark name={name} src={preview?.file === inputLogo ? preview?.src : undefined} />}
        <Field id={id + '-logo'} label="Logo ou foto de perfil (opcional)">
          <input ref={fileInput} id={id + '-logo'} type="file" accept={logoTypes.join(',')}
            aria-invalid={Boolean(fileError || errors.logoUploadId?.[0])}
            aria-describedby={id + '-logo-help' + (fileError || errors.logoUploadId?.[0] ? ' ' + id + '-logo-error' : '')}
            onChange={event => selectLogo(event.target)} />
          <small id={id + '-logo-help'}>Use uma imagem autorizada em JPG, PNG ou WebP, de até 5 MB.</small>
          {(fileError || errors.logoUploadId?.[0]) &&
            <small className="admin-inline-error" id={id + '-logo-error'} role="alert">{fileError || errors.logoUploadId[0]}</small>}
        </Field>
        {institution?.logoUrl && logo.kind === 'keep' && (
          <button type="button" className="button" onClick={() => clearLogo({ kind: 'remove' })}>Remover logo</button>
        )}
        {(logo.kind !== 'keep' || fileError) && (
          <button type="button" className="button" onClick={() => clearLogo({ kind: 'keep' })}>
            {logo.kind === 'remove' ? 'Manter logo atual' : 'Limpar arquivo'}
          </button>
        )}
      </div>
    </>
  );
}
