import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Cloud, CloudOff, DatabaseBackup, Download, Eye, FileUp, HardDrive, Plus, RefreshCw, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import type { BackupRecord } from '../../shared/types';
import { formatDate } from '../../shared/calc';
import { apiDownload, apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth';
import { downloadBlob, formatBytes } from '../lib/files';
import { useSync } from '../lib/syncContext';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Input, Modal, PageHeader, StatCard, Textarea, cx } from '../components/ui';

type RestoreTarget = { kind: 'stored'; backup: BackupRecord } | { kind: 'upload'; file: File } | null;

export default function BackupsPage() {
  const { online } = useAuth();
  const { syncNow } = useSync();
  const toast = useToast();

  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [cloudConfigured, setCloudConfigured] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget>(null);
  const [confirmText, setConfirmText] = useState('');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (!online) return;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch<{ backups: BackupRecord[]; cloud_configured: boolean }>('/api/backups', { timeoutMs: 30_000 });
      setBackups(res.backups ?? []);
      setCloudConfigured(!!res.cloud_configured);
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load backups.');
    } finally {
      setLoading(false);
    }
  }, [online]);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(() => {
    const completed = backups.filter((b) => b.status === 'completed');
    const localSize = completed.reduce((s, b) => s + Number(b.size_bytes || 0), 0);
    const last = [...backups].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    const cloudCopies = completed.filter((b) => b.storage === 'cloud' || b.storage === 'local+cloud').length;
    return { total: backups.length, completed: completed.length, failed: backups.length - completed.length, localSize, last, cloudCopies };
  }, [backups]);

  const createBackup = async () => {
    if (!online) return;
    setCreating(true);
    try {
      const res = await apiFetch<{ backup: BackupRecord; message: string }>('/api/backups', { method: 'POST', body: JSON.stringify({ note: note.trim() || null }), timeoutMs: 120_000 });
      if (res.backup?.status === 'completed') toast.success(res.message || 'Backup created and verified.', `Backup complete · ${formatBytes(res.backup.size_bytes)}`);
      else toast.warning(res.message || 'The local backup was verified, but the cloud copy failed. Read the note in the list.', 'Backup partly completed');
      setNote('');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not create a backup.');
    } finally {
      setCreating(false);
    }
  };

  const download = async (b: BackupRecord) => {
    setBusyId(b.id);
    setBusyAction('download');
    try {
      const blob = await apiDownload(`/api/backups/${b.id}/download`);
      downloadBlob(blob, b.filename);
      toast.success(`${b.filename} downloaded. Keep it in a safe place away from this computer.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not download the backup.');
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  };

  const verify = async (b: BackupRecord) => {
    setBusyId(b.id);
    setBusyAction('verify');
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(`/api/backups/${b.id}/verify`, { method: 'POST', timeoutMs: 120_000 });
      if (res.ok) toast.success(res.message || 'Backup verified: it can be decrypted and read.');
      else toast.error(res.message || 'Backup verification failed.', 'Backup problem');
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not verify the backup.');
    } finally {
      setBusyId(null);
      setBusyAction(null);
    }
  };

  const doDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/backups/${deleteTarget.id}`, { method: 'DELETE' });
      toast.success(`Backup ${deleteTarget.filename} was deleted.`);
      setDeleteTarget(null);
      await load();
    } catch (err: any) {
      toast.error(err?.message || 'Could not delete the backup.');
    } finally {
      setDeleting(false);
    }
  };

  const openRestoreStored = (b: BackupRecord) => {
    setRestoreTarget({ kind: 'stored', backup: b });
    setConfirmText('');
    setRestoreError(null);
  };
  const openRestoreUpload = (file: File) => {
    setRestoreTarget({ kind: 'upload', file });
    setConfirmText('');
    setRestoreError(null);
  };

  const submitRestore = async () => {
    if (!restoreTarget) return;
    setRestoreError(null);
    if (confirmText.trim() !== 'RESTORE') {
      setRestoreError('Type RESTORE in capital letters to confirm.');
      return;
    }
    setRestoring(true);
    try {
      if (restoreTarget.kind === 'stored') {
        await apiFetch(`/api/backups/${restoreTarget.backup.id}/restore`, { method: 'POST', body: JSON.stringify({ confirm: 'RESTORE' }), timeoutMs: 180_000 });
      } else {
        const fd = new FormData();
        fd.append('confirm', 'RESTORE');
        fd.append('file', restoreTarget.file, restoreTarget.file.name);
        await apiFetch('/api/backups/restore-upload', { method: 'POST', body: fd, timeoutMs: 180_000 });
      }
      toast.success('Backup restored. All business data was replaced with the backup contents. This device is refreshing now.', 'Restore complete');
      setRestoreTarget(null);
      setUploadFile(null);
      if (fileRef.current) fileRef.current.value = '';
      await syncNow();
      await load();
    } catch (err: any) {
      setRestoreError(err?.message || 'Could not restore this backup. Nothing was changed.');
    } finally {
      setRestoring(false);
    }
  };

  const pickUpload = (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    if (!/\.ojbak$/i.test(file.name)) {
      setUploadError('Choose a backup file that ends with .ojbak. Other file types are not accepted.');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    if (file.size > 190 * 1024 * 1024) {
      setUploadError('This file is larger than 190 MB. It cannot be uploaded.');
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setUploadFile(file);
  };

  if (!online) {
    return (
      <div>
        <PageHeader title="Backups" subtitle="Create, verify, download and restore encrypted backups of the whole shop database." />
        <Card>
          <div className="flex flex-col items-center px-4 py-12 text-center">
            <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-50 text-amber-600">
              <CloudOff className="h-7 w-7" />
            </div>
            <h2 className="text-lg font-extrabold text-ink-900">Backups need an internet connection</h2>
            <p className="mt-1.5 max-w-lg text-sm leading-relaxed text-ink-500">
              Backups are created from the complete shop database on the server, not from this device. Connect to the internet to create, download or restore a backup. Offline sales stay safe on this device and sync when you reconnect.
            </p>
            <Button className="mt-4" variant="outline" onClick={() => void load()} icon={<RefreshCw className="h-4 w-4" />}>
              Try again
            </Button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Backups & Restore"
        subtitle="Encrypted copies of the whole shop database: products, sales, customers, credit, cashbook, employees and settings. Only the owner can manage backups."
        actions={
          <Button variant="outline" onClick={() => void load()} loading={loading} icon={<RefreshCw className="h-4 w-4" />}>
            Refresh
          </Button>
        }
      />

      {loadError ? (
        <div className="mb-4">
          <Alert tone="error" title="Could not load backups" action={<Button size="sm" variant="outline" onClick={() => void load()}>Retry</Button>}>
            {loadError}
          </Alert>
        </div>
      ) : null}

      <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatCard title="Completed backups" value={String(stats.completed)} subtitle={stats.failed > 0 ? `${stats.failed} failed attempt(s) recorded` : 'All verified when created'} icon={<DatabaseBackup className="h-5 w-5" />} tone="brand" />
        <StatCard title="Last backup" value={stats.last ? formatDate(stats.last.created_at, false) : 'None yet'} subtitle={stats.last ? `${formatDate(stats.last.created_at, true)} · ${formatBytes(stats.last.size_bytes)}` : 'Create your first backup today'} icon={<ShieldCheck className="h-5 w-5" />} tone={stats.last ? 'green' : 'amber'} />
        <StatCard title="Local backup folder used" value={formatBytes(stats.localSize)} subtitle="Sum of completed backup files" icon={<HardDrive className="h-5 w-5" />} tone="ink" />
        <StatCard title="Cloud copies" value={String(stats.cloudCopies)} subtitle={cloudConfigured ? 'Cloud storage is configured' : 'No cloud storage configured'} icon={<Cloud className="h-5 w-5" />} tone={cloudConfigured ? 'blue' : 'ink'} />
      </div>

      <Alert tone="info" title="Why backups matter">
        A backup protects the shop if the server is lost, a computer fails or data is changed by mistake. Backups are compressed and encrypted with AES-256-GCM before they are stored. <strong>Keep the backup encryption key safe:</strong> without it, a backup file cannot be restored, even by the developer. Download a copy of important backups to a USB drive or another computer and keep it away from the shop.
      </Alert>

      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Create a new backup now" subtitle="The system saves a local copy, decrypts it again to check it is complete, then records it in the list below." icon={<Plus className="h-5 w-5" />} />
          <div className="space-y-3">
            <Input label="Note (optional)" placeholder="e.g. End of December backup, before stocktake" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
            <Button onClick={() => void createBackup()} loading={creating} icon={<DatabaseBackup className="h-4 w-4" />}>
              Create backup now
            </Button>
            <p className="text-[11px] leading-relaxed text-ink-500">Automatic backups follow the schedule in Settings (currently set by the owner). If a scheduled backup fails, it is recorded here with status “failed” and the reason.</p>
          </div>
        </Card>

        <Card>
          <CardHeader title="Restore from a backup file" subtitle="Use this on a new server, or after a serious problem, to bring back data from a downloaded .ojbak file." icon={<FileUp className="h-5 w-5" />} />
          <input ref={fileRef} type="file" accept=".ojbak" className="hidden" onChange={(e) => pickUpload(e.target.files?.[0])} />
          <div className="space-y-3">
            <button type="button" onClick={() => fileRef.current?.click()} className="flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-ink-200 px-4 py-7 text-center transition hover:border-brand-400 hover:bg-brand-50/40">
              <FileUp className="h-7 w-7 text-brand-500" />
              <span className="text-sm font-bold text-ink-800">{uploadFile ? uploadFile.name : 'Click to choose a .ojbak backup file'}</span>
              <span className="text-xs text-ink-500">{uploadFile ? formatBytes(uploadFile.size) : 'Encrypted backup file created by this system'}</span>
            </button>
            {uploadError ? <Alert tone="error">{uploadError}</Alert> : null}
            <Button variant="outline" disabled={!uploadFile} onClick={() => uploadFile && openRestoreUpload(uploadFile)} icon={<RotateCcw className="h-4 w-4" />}>
              Restore from selected file…
            </Button>
            <p className="text-[11px] leading-relaxed text-ink-500">The file is decrypted and checked before anything is replaced. Restoring needs the same backup encryption key that was used to create the file. Restoring replaces all current business data — create a fresh backup first.</p>
          </div>
        </Card>
      </div>

      <Card padding={false} className="mt-5 overflow-hidden">
        <div className="border-b border-ink-100 px-4 py-4 sm:px-5">
          <CardHeader className="!mb-0" title="Backup history" subtitle="Every backup attempt on this shop server, newest first" icon={<DatabaseBackup className="h-5 w-5" />} action={<Badge tone="gray">{backups.length} record(s)</Badge>} />
        </div>
        {loading && backups.length === 0 ? (
          <div className="flex items-center justify-center gap-3 py-14 text-sm text-ink-500">
            <RefreshCw className="h-5 w-5 animate-spin text-brand-600" /> Loading backups…
          </div>
        ) : backups.length === 0 ? (
          <EmptyState icon={<DatabaseBackup className="h-6 w-6" />} title="No backups yet" description="Create your first backup now. Do it before stocktakes, price changes, large imports or any risky work." />
        ) : (
          <div className="scroll-area overflow-x-auto">
            <table className="table-base min-w-[1040px]">
              <thead>
                <tr>
                  <th>Created</th>
                  <th>Backup file</th>
                  <th className="!text-right">Size</th>
                  <th>Storage</th>
                  <th>Status</th>
                  <th>Verified</th>
                  <th>Created by</th>
                  <th className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b) => {
                  const rowBusy = busyId === b.id;
                  return (
                    <tr key={b.id}>
                      <td className="whitespace-nowrap text-xs">{formatDate(b.created_at, true)}</td>
                      <td>
                        <p className="font-mono text-xs font-semibold text-ink-900">{b.filename}</p>
                        {b.note ? <p className="mt-0.5 max-w-[260px] truncate text-[11px] text-ink-500" title={b.note}>{b.note}</p> : null}
                      </td>
                      <td className="text-right tabular-nums">{formatBytes(b.size_bytes)}</td>
                      <td>
                        <Badge tone={b.storage === 'local+cloud' ? 'blue' : b.storage === 'cloud' ? 'violet' : 'gray'}>{b.storage === 'local+cloud' ? 'Local + cloud' : b.storage === 'cloud' ? 'Cloud' : 'Local'}</Badge>
                      </td>
                      <td>
                        <Badge tone={b.status === 'completed' ? 'green' : 'red'}>{b.status === 'completed' ? 'Completed' : 'Failed'}</Badge>
                      </td>
                      <td className="whitespace-nowrap text-xs text-ink-500">{b.verified_at ? formatDate(b.verified_at, true) : '—'}</td>
                      <td className="text-xs">{b.created_by_name || '—'}</td>
                      <td className="text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1">
                          <Button size="sm" variant="outline" onClick={() => void download(b)} loading={rowBusy && busyAction === 'download'} disabled={rowBusy} icon={<Download className="h-3.5 w-3.5" />}>
                            Download
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => void verify(b)} loading={rowBusy && busyAction === 'verify'} disabled={rowBusy} icon={<Eye className="h-3.5 w-3.5" />}>
                            Verify
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => openRestoreStored(b)} disabled={rowBusy} icon={<RotateCcw className="h-3.5 w-3.5" />} className="text-amber-700 hover:bg-amber-50">
                            Restore
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setDeleteTarget(b)} disabled={rowBusy} icon={<Trash2 className="h-3.5 w-3.5" />} className="text-red-600 hover:bg-red-50">
                            Delete
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {backups.length > 0 ? (
          <div className="border-t border-ink-100 bg-ink-50/60 px-4 py-3 text-xs text-ink-500">
            Showing {backups.length} backup attempt(s). “Verify” decrypts the stored file and confirms it is readable. A failed backup stays in the list so the owner can see what went wrong.
          </div>
        ) : null}
      </Card>

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={doDelete}
        loading={deleting}
        title="Delete this backup?"
        confirmLabel="Delete backup"
        message={
          <div className="space-y-2">
            <p>
              <strong className="break-all">{deleteTarget?.filename}</strong> will be removed from the server{busyAction ? '' : deleteTarget?.cloud_key ? ' and from cloud storage' : ''}.
            </p>
            <p>This cannot be undone. Any copies you downloaded to a USB drive or another computer are not affected.</p>
          </div>
        }
      />

      {/* Restore confirmation modal */}
      <Modal
        open={!!restoreTarget}
        onClose={() => (restoring ? undefined : setRestoreTarget(null))}
        closeOnBackdrop={!restoring}
        title="Restore backup — this replaces all business data"
        subtitle={restoreTarget?.kind === 'stored' ? `${restoreTarget.backup.filename} · created ${formatDate(restoreTarget.backup.created_at, true)}` : restoreTarget?.kind === 'upload' ? `Uploaded file: ${restoreTarget.file.name} · ${formatBytes(restoreTarget.file.size)}` : ''}
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setRestoreTarget(null)} disabled={restoring}>
              Cancel
            </Button>
            <Button variant="danger" onClick={() => void submitRestore()} loading={restoring} disabled={confirmText.trim() !== 'RESTORE'} icon={<RotateCcw className="h-4 w-4" />}>
              Restore and replace all data
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {restoreError ? <Alert tone="error" title="Restore failed">{restoreError}</Alert> : null}
          <Alert tone="warning" title="Read this before you continue">
            Restoring erases all current sales, products, customers, suppliers, purchases, expenses, cashbook entries, credit records, employees and settings on the server, and replaces them with the backup contents. This cannot be undone from the app.
          </Alert>
          <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-ink-600">
            <li>Create a fresh backup first if the current data may still be useful.</li>
            <li>Other devices will receive the restored data the next time they sync. Changes still waiting in their offline queues may then fail and appear in their Sync Center.</li>
            <li>Your current sign-in is kept so you can continue straight away.</li>
            <li>Restoring a file from another shop or an old backup will bring back old prices, stock and debts.</li>
          </ul>
          {restoreTarget?.kind === 'stored' && restoreTarget.backup.status !== 'completed' ? (
            <Alert tone="warning">This backup is marked as failed or partly completed. Its contents may be incomplete. Prefer a completed, verified backup if one exists.</Alert>
          ) : null}
          <div>
            <label htmlFor="restore-confirm" className="label">
              Type <span className="font-mono text-red-600">RESTORE</span> in capital letters to confirm <span className="text-red-500">*</span>
            </label>
            <input id="restore-confirm" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder="RESTORE" autoComplete="off" className="input font-mono uppercase tracking-wider" disabled={restoring} autoFocus />
          </div>
          {restoring ? (
            <div className="flex items-center gap-3 rounded-xl bg-ink-50 px-4 py-3 text-sm text-ink-600">
              <RefreshCw className="h-4 w-4 animate-spin text-brand-600" /> Restoring backup. Do not close this window or stop the server…
            </div>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
