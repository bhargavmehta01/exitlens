import React, { useState } from 'react';
import { Lock, X } from 'lucide-react';
import { loginUser, registerUser } from '../api';
import type { AuthUser } from '../types';

interface Props {
  open: boolean;
  onClose: () => void;
  onSuccess: (user: AuthUser) => void;
}

export const AuthModal: React.FC<Props> = ({ open, onClose, onSuccess }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const user = mode === 'login' ? await loginUser(email, password) : await registerUser(email, password, name);
      onSuccess(user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="card-surface w-full max-w-md p-6 space-y-4 shadow-2xl">
        <div className="flex items-start justify-between">
          <div>
            <div className="flex items-center gap-2 text-[var(--accent-gold)] text-xs font-semibold uppercase tracking-wider">
              <Lock className="w-3.5 h-3.5" /> Private Account
            </div>
            <h2 className="font-serif-display text-3xl text-[var(--ink-primary)] mt-1">
              {mode === 'login' ? 'Sign In to My Portfolio' : 'Create Your Private Account'}
            </h2>
            <p className="text-xs text-[var(--ink-muted)] mt-1">
              Each account is completely isolated — friends cannot see your Schwab accounts or holdings.
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--ink-muted)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-3">
          {mode === 'register' && (
            <label className="block space-y-1 text-xs">
              <span className="text-[var(--ink-muted)] font-semibold uppercase text-[10px]">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bhargav" className="w-full px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
            </label>
          )}
          <label className="block space-y-1 text-xs">
            <span className="text-[var(--ink-muted)] font-semibold uppercase text-[10px]">Email</span>
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" className="w-full px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="text-[var(--ink-muted)] font-semibold uppercase text-[10px]">Password</span>
            <input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Minimum 8 characters" className="w-full px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
          </label>

          {error && <div className="text-xs text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">{error}</div>}

          <button type="submit" disabled={busy} className="w-full py-2.5 rounded-xl text-xs font-semibold bg-slate-900 text-amber-100 hover:bg-slate-800 disabled:opacity-50 cursor-pointer">
            {busy ? 'Working…' : mode === 'login' ? 'Sign In' : 'Create Private Account'}
          </button>
        </form>

        <div className="text-center text-xs text-[var(--ink-muted)]">
          {mode === 'login' ? (
            <>New here? <button onClick={() => setMode('register')} className="text-[var(--accent-gold)] font-semibold hover:underline cursor-pointer">Create an account</button></>
          ) : (
            <>Already have an account? <button onClick={() => setMode('login')} className="text-[var(--accent-gold)] font-semibold hover:underline cursor-pointer">Sign in</button></>
          )}
        </div>
      </div>
    </div>
  );
};
