import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X, Mail, KeyRound, Loader2, AlertCircle, CheckCircle2, FolderOpen, HardDrive,
  RefreshCw, Unplug, RotateCcw, ShieldCheck, Smartphone,
} from 'lucide-react';
import { cn } from '../lib/utils';
import {
  signInWithPassword, signUpWithPassword, sendPasswordReset, type VaultUser,
} from '../lib/backend';
import {
  chooseDeviceFolder, usePrivateDeviceStorage, reconnectDeviceFolder, disconnectDeviceFolder,
  syncDeviceVault, listDeviceBackups, readDeviceBackup, restoreDeviceMedia,
  subscribeDeviceStorage, getDeviceState, type DeviceState, type DeviceBackupInfo,
} from '../lib/deviceFolder';
import type { Folder, Note } from '../lib/vaultTypes';

/* ------------------------------------------------------------------- auth */

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSignedIn: (user: VaultUser) => void;
}

const formatBytes = (bytes: number) => {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const exponent = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** exponent).toFixed(exponent ? 1 : 0)} ${units[exponent]}`;
};

export const AuthModal = ({ isOpen, onClose, onSignedIn }: AuthModalProps) => {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) { setError(null); setNotice(null); setBusy(false); setPassword(''); }
  }, [isOpen]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setError(null); setNotice(null);
    if (!/.+@.+\..+/.test(email.trim())) { setError('Enter a valid email address.'); return; }
    if (password.length < 6) { setError('Use at least 6 characters for the password.'); return; }
    setBusy(true);
    try {
      if (mode === 'signin') {
        const user = await signInWithPassword(email, password);
        onSignedIn(user);
        onClose();
      } else {
        const result = await signUpWithPassword(email, password, name);
        if (result.needsConfirmation) {
          setNotice('Account created. Check your email to confirm it, then sign in here.');
          setMode('signin');
        } else {
          onSignedIn(result.user);
          onClose();
        }
      }
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const resetPassword = async () => {
    if (!/.+@.+\..+/.test(email.trim())) { setError('Enter your email above first, then tap “Forgot password”.'); return; }
    setBusy(true); setError(null); setNotice(null);
    try {
      await sendPasswordReset(email);
      setNotice('Password reset link sent. Open it on this device, then set a new password here.');
    } catch (err: any) {
      setError(err?.message || 'Could not send the reset email.');
    } finally { setBusy(false); }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="fixed inset-0 z-[9999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          onClick={onClose}
          role="dialog" aria-modal="true" aria-label="Sign in to cloud sync"
        >
          <motion.div
            initial={{ opacity: 0, y: 16, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 16, scale: 0.98 }}
            onClick={event => event.stopPropagation()}
            className="w-full max-w-sm bg-surface border border-white/10 rounded-2xl p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-text">{mode === 'signin' ? 'Sign in to sync' : 'Create your account'}</h2>
                <p className="text-xs text-text/50 mt-1">Notes stay on this device first. Signing in adds the encrypted cloud copy.</p>
              </div>
              <button onClick={onClose} className="p-1 rounded-lg text-text/40 hover:text-text" aria-label="Close"><X className="w-5 h-5" /></button>
            </div>

            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/5 border border-white/10 text-xs font-semibold">
              <button type="button" onClick={() => { setMode('signin'); setError(null); }} className={cn('py-2 rounded-lg transition-colors', mode === 'signin' ? 'bg-accent text-on-accent' : 'text-text/60 hover:text-text')}>Sign in</button>
              <button type="button" onClick={() => { setMode('signup'); setError(null); }} className={cn('py-2 rounded-lg transition-colors', mode === 'signup' ? 'bg-accent text-on-accent' : 'text-text/60 hover:text-text')}>Create account</button>
            </div>

            <form onSubmit={submit} className="space-y-3">
              {mode === 'signup' && (
                <label className="block text-xs font-semibold text-text/60">
                  Display name (optional)
                  <input value={name} onChange={e => setName(e.target.value)} autoComplete="name" className="mt-1 w-full px-3 py-2 rounded-xl bg-white/5 border border-white/10 text-text text-sm outline-none focus:border-accent" placeholder="Your name" />
                </label>
              )}
              <label className="block text-xs font-semibold text-text/60">
                Email
                <div className="relative mt-1">
                  <Mail className="w-4 h-4 text-text/30 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input value={email} onChange={e => setEmail(e.target.value)} type="email" inputMode="email" autoComplete="email" required className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/5 border border-white/10 text-text text-sm outline-none focus:border-accent" placeholder="you@example.com" />
                </div>
              </label>
              <label className="block text-xs font-semibold text-text/60">
                Password
                <div className="relative mt-1">
                  <KeyRound className="w-4 h-4 text-text/30 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input value={password} onChange={e => setPassword(e.target.value)} type="password" autoComplete={mode === 'signin' ? 'current-password' : 'new-password'} required minLength={6} className="w-full pl-9 pr-3 py-2 rounded-xl bg-white/5 border border-white/10 text-text text-sm outline-none focus:border-accent" placeholder="At least 6 characters" />
                </div>
              </label>

              {error && <div role="alert" className="flex items-start gap-2 text-xs text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded-xl p-2.5"><AlertCircle className="w-4 h-4 shrink-0" /><span>{error}</span></div>}
              {notice && <div role="status" className="flex items-start gap-2 text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-xl p-2.5"><CheckCircle2 className="w-4 h-4 shrink-0" /><span>{notice}</span></div>}

              <button type="submit" disabled={busy} className="w-full flex items-center justify-center gap-2 py-2.5 rounded-xl bg-accent text-on-accent font-semibold text-sm hover:bg-accent/90 disabled:opacity-60 transition-colors">
                {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {mode === 'signin' ? 'Sign in' : 'Create account'}
              </button>
            </form>

            <div className="flex items-center justify-between text-[11px] text-text/45">
              <button type="button" onClick={resetPassword} disabled={busy} className="underline hover:text-text">Forgot password?</button>
              <span className="flex items-center gap-1"><ShieldCheck className="w-3 h-3" /> Private by default</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/* -------------------------------------------------------- device storage */

interface DevicePanelProps {
  onRestore: (notes: Note[], folders: Folder[], mediaCount: number) => void;
  onNotify: (message: string, tone: 'success' | 'error' | 'info') => void;
}

export const DeviceStoragePanel = ({ onRestore, onNotify }: DevicePanelProps) => {
  const [state, setState] = useState<DeviceState>(() => getDeviceState());
  const [backups, setBackups] = useState<DeviceBackupInfo[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => subscribeDeviceStorage(() => setState(getDeviceState())), []);
  useEffect(() => {
    if (!state.mode) { setBackups([]); return; }
    void listDeviceBackups().then(setBackups).catch(() => undefined);
  }, [state.mode, state.lastSync]);

  const run = async (label: string, action: () => Promise<unknown>) => {
    setBusy(label); setError(null);
    try { await action(); }
    catch (err: any) { setError(err?.message || 'That action could not be completed.'); }
    finally { setBusy(null); setState(getDeviceState()); }
  };

  const restore = (info: DeviceBackupInfo) => run('restore', async () => {
    const backup = await readDeviceBackup(info.scope);
    const mediaCount = await restoreDeviceMedia(info.scope, backup.mediaIds);
    onRestore(backup.notes, backup.folders, mediaCount);
  });

  return (
    <div className="p-3.5 rounded-xl bg-white/[0.04] border border-white/10 text-sm space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-2 font-semibold text-text"><Smartphone className="w-4 h-4 text-accent" /> Phone folder</span>
        <span className={cn('text-[10px] px-2 py-0.5 rounded-md font-semibold uppercase tracking-wide border',
          state.mode ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' : 'bg-white/10 text-text/60 border-white/15')}>
          {state.mode ? 'On' : 'Off'}
        </span>
      </div>

      {!state.mode && (
        <p className="text-xs text-text/50 leading-relaxed">
          Keep a second, human-readable copy of every note and image in a folder on this phone. Notes stay readable without the app.
        </p>
      )}

      {state.mode && (
        <div className="space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-text/50">Location</span>
            <span className="font-medium text-text truncate max-w-[60%]">{state.name}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-text/50">Last mirror</span>
            <span className="font-medium text-text">{state.lastSync ? new Date(state.lastSync).toLocaleString() : 'Not yet'}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-text/50">Files written</span>
            <span className="font-medium text-text">{state.files} · {formatBytes(state.bytes)}</span>
          </div>
          {state.permission !== 'granted' && (
            <p className="text-amber-300 text-[11px]">The browser paused folder access. Tap “Reconnect” to allow writes again.</p>
          )}
          {state.syncing && <p className="text-text/50 flex items-center gap-1.5"><Loader2 className="w-3 h-3 animate-spin" /> Mirroring notes…</p>}
        </div>
      )}

      {error && <p role="alert" className="text-[11px] text-amber-300">{error}</p>}
      {state.error && !error && <p role="alert" className="text-[11px] text-amber-300">{state.error}</p>}

      <div className="flex flex-wrap gap-2 pt-0.5">
        {!state.mode && state.supported.folderPicker && (
          <button onClick={() => run('choose', async () => { await chooseDeviceFolder(); onNotify('Folder connected. Your notes will mirror there automatically.', 'success'); })}
            disabled={Boolean(busy)} className="flex-1 min-w-[140px] flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-accent text-on-accent text-xs font-semibold disabled:opacity-60">
            {busy === 'choose' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderOpen className="w-3.5 h-3.5" />} Choose folder
          </button>
        )}
        {!state.mode && state.supported.opfs && (
          <button onClick={() => run('opfs', async () => { await usePrivateDeviceStorage(); onNotify('Device storage connected. Notes mirror to the phone automatically.', 'success'); })}
            disabled={Boolean(busy)} className="flex-1 min-w-[140px] flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-white/[0.06] border border-white/10 text-text text-xs font-semibold disabled:opacity-60">
            {busy === 'opfs' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <HardDrive className="w-3.5 h-3.5" />} Use device storage
          </button>
        )}
        {state.mode && state.permission !== 'granted' && (
          <button onClick={() => run('reconnect', reconnectDeviceFolder)} disabled={Boolean(busy)} className="flex-1 py-2 px-3 rounded-lg bg-accent text-on-accent text-xs font-semibold disabled:opacity-60">
            {busy === 'reconnect' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : 'Reconnect folder'}
          </button>
        )}
        {state.mode && (
          <>
            <button onClick={() => run('sync', syncDeviceVault)} disabled={Boolean(busy)} className="flex-1 py-2 px-3 rounded-lg bg-white/[0.06] border border-white/10 text-text text-xs font-semibold disabled:opacity-60 flex items-center justify-center gap-1.5">
              {busy === 'sync' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />} Mirror now
            </button>
            <button onClick={() => run('disconnect', async () => { await disconnectDeviceFolder(); onNotify('Phone folder disconnected. Notes remain in this browser and in the cloud.', 'info'); })} disabled={Boolean(busy)} className="py-2 px-3 rounded-lg bg-white/[0.06] border border-white/10 text-text/70 hover:text-text text-xs font-semibold disabled:opacity-60 flex items-center justify-center gap-1.5">
              <Unplug className="w-3.5 h-3.5" /> Disconnect
            </button>
          </>
        )}
      </div>

      {!state.supported.folderPicker && !state.mode && (
        <p className="text-[11px] text-text/40">This browser cannot show a system folder picker (common on Android/iOS). “Use device storage” writes real files into the app's private, persistent device folder instead.</p>
      )}

      {state.mode && backups.length > 0 && (
        <div className="pt-1 space-y-1.5">
          <div className="text-[10px] font-bold uppercase tracking-wider text-text/40">Restore from this folder</div>
          {backups.slice(0, 3).map(backup => (
            <div key={backup.scope} className="flex items-center justify-between gap-2 text-xs">
              <span className="truncate text-text/70">{backup.label} · {backup.noteCount} notes · {new Date(backup.exportedAt).toLocaleDateString()}</span>
              <button onClick={() => restore(backup)} disabled={Boolean(busy)} className="shrink-0 flex items-center gap-1 py-1 px-2 rounded-md bg-white/[0.06] border border-white/10 text-text text-[11px] font-semibold disabled:opacity-60">
                {busy === 'restore' ? <Loader2 className="w-3 h-3 animate-spin" /> : <RotateCcw className="w-3 h-3" />} Restore
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
