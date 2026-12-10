'use client';

import React, { useState } from 'react';
import {
  Loader2,
  Lock,
  Mail,
  UserCheck,
  LogOut,
  Shield,
  Eye,
  EyeOff,
} from 'lucide-react';
import { getSupabaseClient } from '@/lib/supabase';

export interface UserSession {
  id: string;
  email: string;
  name: string;
  role: string;
}

interface LoginFormProps {
  onSignIn: (user: UserSession) => void;
  onSuccess?: () => void;
}

export function LoginForm({ onSignIn, onSuccess }: LoginFormProps) {
  const [email, setEmail] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const rawEmail = email.trim().toLowerCase();
    if (!rawEmail) {
      setErrorMsg('Masukkan email terlebih dahulu.');
      return;
    }
    if (!password) {
      setErrorMsg('Masukkan password terlebih dahulu.');
      return;
    }

    const loginEmail =
      rawEmail === 'josuaesp' ? 'josuaesp@gmail.com' : rawEmail;

    setIsLoading(true);
    try {
      const supabase = getSupabaseClient();
      const { data, error } = await supabase.auth.signInWithPassword({
        email: loginEmail,
        password,
      });

      if (error || !data.user) {
        const msg = (error?.message || '').toLowerCase();
        if (msg.includes('email not confirmed')) {
          setErrorMsg('Email belum dikonfirmasi di Supabase Auth.');
        } else if (
          msg.includes('invalid login credentials') ||
          msg.includes('invalid_credentials')
        ) {
          setErrorMsg('Email atau password salah.');
        } else {
          setErrorMsg(error?.message || 'Gagal login ke Supabase.');
        }
        return;
      }

      const resolvedEmail = data.user.email || loginEmail;
      const metaName =
        (data.user.user_metadata?.full_name as string | undefined) ||
        (data.user.user_metadata?.name as string | undefined) ||
        resolvedEmail.split('@')[0] ||
        'Pengguna';
      const formattedName =
        metaName.trim().charAt(0).toUpperCase() + metaName.trim().slice(1);

      onSignIn({
        id: data.user.id,
        email: resolvedEmail,
        name: formattedName,
        role: 'Pemilik Utama',
      });
      if (onSuccess) onSuccess();
    } catch {
      setErrorMsg('Koneksi ke server autentikasi Supabase gagal.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 text-left">
      <div>
        <label
          htmlFor="auth-email"
          className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
        >
          Email
        </label>
        <div className="relative">
          <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            id="auth-email"
            type="text"
            autoComplete="username"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (errorMsg) setErrorMsg('');
            }}
            placeholder="Masukkan email"
            className="w-full rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-10 pr-3.5 py-2.5 text-sm text-slate-900 dark:text-zinc-100"
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="auth-password"
          className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 mb-1"
        >
          Password
        </label>
        <div className="relative">
          <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            id="auth-password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (errorMsg) setErrorMsg('');
            }}
            placeholder="Masukkan password"
            className="w-full rounded-xl border border-slate-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 pl-10 pr-10 py-2.5 text-sm text-slate-900 dark:text-zinc-100"
          />
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={showPassword ? 'Sembunyikan password' : 'Lihat password'}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200"
          >
            {showPassword ? (
              <EyeOff className="w-4 h-4" />
            ) : (
              <Eye className="w-4 h-4" />
            )}
          </button>
        </div>
      </div>

      {errorMsg && (
        <p className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-3 text-xs font-medium text-rose-600 dark:text-rose-400">
          {errorMsg}
        </p>
      )}

      <button
        type="submit"
        disabled={isLoading}
        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-sky-500 hover:bg-sky-400 text-white py-2.5 px-4 text-sm font-bold transition-colors"
      >
        {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
        <span>Masuk</span>
      </button>
    </form>
  );
}

interface AuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: UserSession | null;
  onSignIn: (user: UserSession) => void;
  onSignOut: () => void;
}

export function AuthModal({
  isOpen,
  onClose,
  currentUser,
  onSignIn,
  onSignOut,
}: AuthModalProps) {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-md p-4"
    >
      <div className="relative w-full max-w-md overflow-hidden rounded-3xl border border-slate-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <span className="text-xs font-semibold text-sky-600 dark:text-sky-400">
              Autentikasi Akun
            </span>
            <h2
              id="auth-modal-title"
              className="text-xl font-bold text-slate-900 dark:text-zinc-50 mt-1"
            >
              {currentUser ? 'Sesi Akun Aktif' : 'Masuk ke ThermoSync'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 dark:hover:bg-zinc-800"
          >
            Tutup
          </button>
        </div>

        {currentUser ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-slate-200 dark:border-zinc-800 bg-slate-50 dark:bg-zinc-950 p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-zinc-100">
                  <UserCheck className="w-4 h-4 text-emerald-500" />
                  <span>{currentUser.name}</span>
                </div>
                <span className="rounded-full bg-emerald-500/10 border border-emerald-500/25 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                  {currentUser.role}
                </span>
              </div>
              <p className="text-xs font-mono text-slate-500 dark:text-zinc-400">
                Email: {currentUser.email}
              </p>
              <p className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                <Shield className="w-3.5 h-3.5 shrink-0" />
                <span>Akses dashboard terverifikasi</span>
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                onSignOut();
                onClose();
              }}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 py-2.5 px-4 text-xs font-bold transition-colors"
            >
              <LogOut className="w-4 h-4" />
              <span>Logout</span>
            </button>
          </div>
        ) : (
          <LoginForm onSignIn={onSignIn} onSuccess={onClose} />
        )}
      </div>
    </div>
  );
}
