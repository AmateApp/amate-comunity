'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { hasRole } from '@amate/db/roles';
import { useT } from '@/i18n/client';
import { ICM_COMMIT, ICM_REPOSITORY, maxArchive } from '@/lib/skills/input';
import { encodeUpload } from './file-base64';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { request, type DocumentSummary, type Workspace } from './types';
import './skill-files.css';

export type SkillDialogState = { parentId: string | null } | { folder: DocumentSummary };
type Details = {
  name?: string;
  description?: string;
  enabled: boolean;
  valid: boolean;
  packageRevision: string;
  origin?: { kind: string; repository?: string; commit?: string };
  diagnostics: { path: string; part: string; message: string }[];
  nextOffset: number | null;
};
export function SkillDialog({
  target,
  workspace,
  documents,
  onClose,
  onSaved,
}: {
  target: SkillDialogState;
  workspace: Workspace;
  documents: DocumentSummary[];
  onClose: () => void;
  onSaved: (id?: string) => void;
}) {
  const t = useT(),
    folder = 'folder' in target ? target.folder : null;
  const requested = 'parentId' in target ? documents.find((d) => d.id === target.parentId) : undefined;
  const destination = requested?.kind === 'folder' ? requested.id : (requested?.parentId ?? '');
  const registered = folder?.skillEnabled != null,
    editable = hasRole(folder?.role ?? workspace.role, 'editor');
  const [mode, setMode] = useState('new'),
    [parentId, setParent] = useState(destination),
    [details, setDetails] = useState<Details | null>(null);
  const [name, setName] = useState(''),
    [description, setDescription] = useState(''),
    [repository, setRepo] = useState(''),
    [file, setFile] = useState<File>();
  const [candidates, setCandidates] = useState<string[]>([]),
    [directory, setDirectory] = useState(''),
    [candidateOffset, setCandidateOffset] = useState<number | null>(null),
    [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const previous = useRef({ input: '', id: '' });
  const post = <T,>(action: string, input: unknown) =>
    request<T>('/api/skills/' + action, { method: 'POST', body: JSON.stringify(input) });
  useEffect(() => {
    if (!registered || !folder) return;
    const ctrl = new AbortController();
    void request<Details>('/api/skills/validate', {
      method: 'POST',
      body: JSON.stringify({ skillId: folder.id }),
      signal: ctrl.signal,
    })
      .then(setDetails)
      .catch((cause) => {
        if (!ctrl.signal.aborted) setError(cause.message);
      });
    return () => ctrl.abort();
  }, [folder, registered]);
  function mutate(action: string, input: Record<string, unknown>) {
    const key = JSON.stringify(input);
    if (previous.current.input !== key) previous.current = { input: key, id: crypto.randomUUID() };
    return post<{ skillId?: string; documentId?: string; candidates?: string[]; nextCandidateOffset?: number | null }>(
      action,
      { ...input, operationId: previous.current.id },
    );
  }
  async function submit(event: FormEvent, more = false) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (folder) {
        if (details)
          await mutate('enable', {
            skillId: folder.id,
            expectedPackageRevision: details.packageRevision,
            enabled: !details.enabled,
          });
        else await mutate('register', { folderId: folder.id, expectedRevision: folder.revision, enabled });
        onSaved(folder.id);
        return;
      }
      if (mode === 'zip' && (!file || file.size > maxArchive)) throw new Error(t('Selecciona un ZIP de hasta 12 MiB.'));
      const source =
        mode === 'zip'
          ? { kind: 'zip', base64: await encodeUpload(file!) }
          : mode === 'icm' || mode === 'github'
            ? {
                kind: 'github',
                repository: mode === 'icm' ? ICM_REPOSITORY : repository,
                ref: mode === 'icm' ? ICM_COMMIT : undefined,
              }
            : {
                kind: 'files',
                files: [
                  {
                    path: 'SKILL.md',
                    encoding: 'utf8',
                    content:
                      '---\nname: ' +
                      JSON.stringify(name) +
                      '\ndescription: ' +
                      JSON.stringify(description) +
                      '\n---\n\n# ' +
                      name +
                      '\n',
                  },
                ],
              };
      const result = await mutate('import', {
        workspaceId: workspace.id,
        parentId: parentId || null,
        expectedParentRevision: documents.find((item) => item.id === parentId)?.revision,
        source,
        directory: more ? undefined : directory || undefined,
        candidateOffset: more ? candidateOffset : undefined,
        enabled,
      });
      if (result.candidates) {
        setCandidates(more ? [...candidates, ...result.candidates] : result.candidates);
        setCandidateOffset(result.nextCandidateOffset ?? null);
        if (!more) setDirectory(result.candidates[0]!);
      } else onSaved(result.documentId);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title={t(
        folder ? (registered ? 'Propiedades de la habilidad' : 'Usar como habilidad') : 'Crear o importar habilidad',
      )}
    >
      <form className="skill-form" onSubmit={submit}>
        {folder ? (
          <>
            <strong>{details?.name || folder.title}</strong>
            {details && (
              <>
                <p>{details.description}</p>
                <p role="status">
                  {t(details.valid ? 'Válida' : 'Con errores')} · {t(details.enabled ? 'Habilitada' : 'Deshabilitada')}
                </p>
                {details.origin && (
                  <p>
                    {t('Origen')} · {details.origin.repository ?? details.origin.kind}{' '}
                    {details.origin.commit?.slice(0, 12)}
                  </p>
                )}
                {details.diagnostics.length > 0 && (
                  <ul>
                    {details.diagnostics.map((d, i) => (
                      <li key={i}>
                        {d.path} · {d.part} · {d.message}
                      </li>
                    ))}
                  </ul>
                )}
                {details.nextOffset !== null && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      void post<Details>('validate', {
                        skillId: folder.id,
                        offset: details.nextOffset,
                        expectedPackageRevision: details.packageRevision,
                      })
                        .then((page) =>
                          setDetails({ ...page, diagnostics: [...details.diagnostics, ...page.diagnostics] }),
                        )
                        .catch((e) => setError(e.message))
                    }
                  >
                    {t('Ver más')}
                  </Button>
                )}
                <a download href={'/api/documents/' + folder.id + '/skill-export?revision=' + details.packageRevision}>
                  {t('Exportar ZIP')}
                </a>
              </>
            )}
          </>
        ) : (
          <>
            <label>
              {t('Destino')}
              <select value={parentId} onChange={(e) => setParent(e.target.value)}>
                {workspace.access !== 'shared' && hasRole(workspace.role, 'editor') && (
                  <option value="">{workspace.name}</option>
                )}
                {documents
                  .filter(
                    (d) => d.kind === 'folder' && hasRole(d.role ?? workspace.role, 'editor') && !d.scribaMemoryEntry,
                  )
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {t('Origen')}
              <select
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value);
                  setCandidates([]);
                  setDirectory('');
                }}
              >
                <option value="new">{t('Nueva habilidad')}</option>
                <option value="icm">ICM Architect</option>
                <option value="zip">{t('Archivo ZIP')}</option>
                <option value="github">GitHub</option>
              </select>
            </label>
            {mode === 'new' && (
              <>
                <label>
                  {t('Nombre')}
                  <input
                    required
                    pattern="[a-z0-9]+(-[a-z0-9]+)*"
                    maxLength={64}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label>
                  {t('Descripción')}
                  <textarea
                    required
                    maxLength={1024}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
              </>
            )}
            {mode === 'github' && (
              <label>
                {t('Repositorio público de GitHub')}
                <input
                  type="url"
                  required
                  value={repository}
                  onChange={(e) => {
                    setRepo(e.target.value);
                    setCandidates([]);
                    setDirectory('');
                  }}
                />
              </label>
            )}
            {mode === 'zip' && (
              <label>
                {t('Archivo ZIP')}
                <input
                  type="file"
                  accept=".zip"
                  required
                  onChange={(e) => {
                    setFile(e.target.files?.[0]);
                    setCandidates([]);
                    setDirectory('');
                  }}
                />
              </label>
            )}
            {candidates.length > 0 && candidateOffset !== null && (
              <Button type="button" variant="outline" disabled={busy} onClick={(e) => void submit(e, true)}>
                {t('Ver más')}
              </Button>
            )}
            {candidates.length > 0 && (
              <label>
                {t('Carpeta del paquete')}
                <select value={directory} onChange={(e) => setDirectory(e.target.value)}>
                  {candidates.map((path) => (
                    <option key={path}>{path}</option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {!registered && (
          <label className="skill-checkbox">
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            {t('Habilitar para solicitudes de agentes')}
          </label>
        )}
        {error && (
          <p role="alert" className="form-error">
            {error}
          </p>
        )}
        {(!folder || editable) && (
          <Button type="submit" disabled={busy || (registered && !details)}>
            {t(
              busy
                ? 'Guardando…'
                : details
                  ? details.enabled
                    ? 'Deshabilitar'
                    : 'Habilitar'
                  : folder
                    ? 'Usar como habilidad'
                    : mode === 'new'
                      ? 'Crear habilidad'
                      : 'Importar habilidad',
            )}
          </Button>
        )}
      </form>
    </Dialog>
  );
}
