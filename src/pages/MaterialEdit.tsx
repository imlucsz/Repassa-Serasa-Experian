import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { categoryLabels, conditionLabels } from '../data/catalog';
import {
  canEditMaterial, editMaterial, OperationError, statusLabels,
  type ManagedMaterial, type MaterialFields,
} from '../data/operations';
import { Field } from '../ui/Field';

const names = ['title', 'description', 'category', 'condition'] as const;
type FieldName = (typeof names)[number];
type Errors = Partial<Record<FieldName, string>>;

type Props = {
  original: ManagedMaterial;
  latest?: ManagedMaterial;
  loading: boolean;
  readFailed: boolean;
  reload: () => void;
  close: () => void;
  settled: (notice: string) => void;
};

export function MaterialEditDialog({ original, latest, loading, readFailed, reload, close, settled }: Props) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const flight = useRef<AbortController | null>(null);
  const [draft, setDraft] = useState<Partial<MaterialFields>>({});
  const [errors, setErrors] = useState<Errors>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const current = latest ?? original;
  const values = { ...current, ...draft };
  const blocked = loading || !latest || !canEditMaterial(current.status);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      flight.current?.abort();
      node.close();
    };
  }, []);

  useEffect(() => {
    const first = names.find((name) => errors[name]);
    const input = first && dialog.current?.querySelector<HTMLElement>('[name="' + first + '"]');
    if (!busy && input) input.focus();
  }, [busy, errors]);

  function dismiss() {
    dialog.current?.close();
    close();
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (flight.current || blocked) return;
    const title = values.title.trim();
    const description = values.description.trim();
    const invalid: Errors = {};
    if (title.length < 3 || title.length > 120) invalid.title = 'Informe um título de 3 a 120 caracteres.';
    if (description.length < 10 || description.length > 1000) invalid.description = 'Escreva uma descrição de 10 a 1.000 caracteres.';
    setError('');
    setErrors(invalid);
    if (Object.keys(invalid).length) return;

    const changes: Partial<MaterialFields> = {};
    if (draft.title !== undefined && title !== current.title) changes.title = title;
    if (draft.description !== undefined && description !== current.description) changes.description = description;
    if (draft.category !== undefined && draft.category !== current.category) changes.category = draft.category;
    if (draft.condition !== undefined && draft.condition !== current.condition) changes.condition = draft.condition;
    if (!Object.keys(changes).length) {
      setError('Nenhuma alteração para salvar.');
      return;
    }

    const controller = new AbortController();
    flight.current = controller;
    setBusy(true);
    try {
      await editMaterial(current, changes, controller.signal);
      if (!controller.signal.aborted) settled('Material atualizado.');
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof OperationError) {
        if (failure.status === 409) {
          setConflict(true);
          reload();
        } else if ([401, 403, 404].includes(failure.status)) {
          settled(failure.message);
        } else {
          const invalidFields: Errors = {};
          for (const name of names) {
            const message = failure.fieldErrors?.[name]?.[0];
            if (message) invalidFields[name] = message;
          }
          setErrors(invalidFields);
          setError(failure.message);
        }
      } else {
        setError('Não foi possível salvar as alterações. Tente novamente.');
      }
    } finally {
      flight.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function inputProps(name: FieldName) {
    return {
      id: id + '-' + name, name, value: values[name], required: true,
      'aria-invalid': errors[name] ? true : undefined,
      'aria-describedby': errors[name] ? id + '-error-' + name : undefined,
    };
  }

  function updateField<K extends FieldName>(name: K, value: MaterialFields[K]) {
    setDraft((previous) => {
      const next = { ...previous };
      if (value === current[name]) delete next[name];
      else next[name] = value;
      return next;
    });
    setErrors((previous) => ({ ...previous, [name]: undefined }));
    setError('');
  }

  function errorText(name: FieldName) {
    return errors[name] && <span className="inst-field-error" id={id + '-error-' + name}>{errors[name]}</span>;
  }

  return (
    <dialog ref={dialog} className="inst-dialog" aria-labelledby={id + '-heading'}
      onCancel={(event) => { event.preventDefault(); if (!busy) dismiss(); }}>
      <form onSubmit={submit} noValidate>
        <h2 id={id + '-heading'}>Editar material</h2>
        {conflict && (
          <div className="inst-edit-conflict">
            <p role="alert">
              O material mudou desde que você abriu a edição. Seu rascunho foi preservado.
            </p>
            {loading ? <p role="status">Consultando os dados atuais…</p>
              : readFailed ? (
                <>
                  <p>Não foi possível atualizar os dados do material.</p>
                  <button className="button" type="button" onClick={reload}>Tentar atualizar</button>
                </>
              ) : latest ? (
                <>
                  <h3>Dados atuais</h3>
                  <dl>
                    <dt>Título</dt><dd>{latest.title}</dd>
                    <dt>Descrição</dt><dd>{latest.description}</dd>
                    <dt>Categoria</dt><dd>{categoryLabels[latest.category]}</dd>
                    <dt>Condição</dt><dd>{conditionLabels[latest.condition]}</dd>
                    <dt>Situação</dt><dd>{statusLabels[latest.status]}</dd>
                  </dl>
                  <p>{canEditMaterial(latest.status)
                    ? 'Confira os dados e o rascunho antes de salvar novamente.'
                    : 'Esta situação não permite editar o material.'}</p>
                </>
              ) : <p>O material saiu desta lista. Feche a edição e consulte o estoque.</p>}
          </div>
        )}
        <fieldset className="inst-edit-fields" disabled={busy || blocked}>
          <Field id={id + '-title'} label="Título">
            <input {...inputProps('title')} minLength={3} maxLength={120} autoFocus
              onChange={(event) => updateField('title', event.target.value)} />
            {errorText('title')}
          </Field>
          <Field id={id + '-description'} label="Descrição">
            <textarea {...inputProps('description')} minLength={10} maxLength={1000} rows={3}
              onChange={(event) => updateField('description', event.target.value)} />
            {errorText('description')}
          </Field>
          <Field id={id + '-category'} label="Categoria">
            <select {...inputProps('category')} onChange={(event) => {
              const value = event.target.value;
              if (Object.hasOwn(categoryLabels, value)) updateField('category', value as MaterialFields['category']);
            }}>
              {Object.entries(categoryLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
            {errorText('category')}
          </Field>
          <Field id={id + '-condition'} label="Condição">
            <select {...inputProps('condition')} onChange={(event) => {
              const value = event.target.value;
              if (Object.hasOwn(conditionLabels, value)) updateField('condition', value as MaterialFields['condition']);
            }}>
              {Object.entries(conditionLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
            </select>
            {errorText('condition')}
          </Field>
        </fieldset>
        {error && <p role="alert">{error}</p>}
        <div className="inst-actions">
          <button className="button" type="button" disabled={busy} onClick={dismiss}>Cancelar</button>
          <button className="button primary" disabled={busy || blocked}>
            {busy ? 'Salvando…' : conflict ? 'Salvar rascunho revisado' : 'Salvar alterações'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
