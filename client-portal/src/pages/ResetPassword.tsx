import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Lock, ArrowRight, Scissors, AlertCircle, CheckCircle2, MailCheck } from 'lucide-react';
import { api } from '../services/api';

/** The password rule the server enforces, worded the way the server words it. */
const MIN_PASSWORD_LENGTH = 8;

/**
 * Pulls the token out of a hash query like `#/reset-password?token=abc`.
 *
 * The reset email links to `…/app/#/reset-password?token=…`, so the query lives
 * inside the hash. react-router's `useSearchParams` reads it once the router is
 * up; this is the fallback for the moment before that, and for a link whose
 * token arrives with extra parameters around it.
 */
export function tokenFromHash(hash: string): string {
  const queryStart = hash.indexOf('?');
  if (queryStart === -1) return '';
  const params = new URLSearchParams(hash.slice(queryStart + 1));
  return (params.get('token') ?? '').trim();
}

/**
 * The page a reset link opens.
 *
 * The token is read from the URL and posted with the new password. The server's
 * own sentence is what the page shows when a link is unknown, already used or
 * past its thirty minutes — so a customer is never told "invalid" when the real
 * reason is that she clicked the link twice.
 */
export const ResetPassword: React.FC = () => {
  const [searchParams] = useSearchParams();
  const token = (searchParams.get('token') ?? '').trim() || tokenFromHash(window.location.hash);

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [saving, setSaving] = useState(false);
  const [doneMessage, setDoneMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || !token) return;

    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("Those passwords don't match. Please type the same one twice.");
      return;
    }

    setError(null);
    setSaving(true);
    const result = await api.resetPassword(token, password);
    setSaving(false);

    if (result.ok) {
      setDoneMessage(result.message);
      setPassword('');
      setConfirm('');
      return;
    }
    setError(result.error);
  };

  return (
    <div className="min-h-[80vh] flex flex-col justify-center px-4 py-10 sm:px-6 lg:px-8 bg-slate-50">
      <div className="sm:mx-auto sm:w-full sm:max-w-md">
        <div className="flex justify-center">
          <div className="flex items-center gap-2 p-3 bg-white rounded-2xl shadow-lg border border-blush-100">
            <Scissors className="h-8 w-8 text-blush-500 -rotate-45" />
            <span className="font-extrabold tracking-tight text-slate-800 text-xl">
              StitchWise <span className="text-blush-500">Studio</span>
            </span>
          </div>
        </div>
        <h1 className="mt-6 text-center text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
          Choose a new password
        </h1>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-5 shadow-xl border border-slate-100 rounded-3xl sm:px-10">
          {doneMessage ? (
            <div role="status" className="space-y-6">
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-start gap-3">
                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                <p className="text-sm text-emerald-800 leading-relaxed">{doneMessage}</p>
              </div>
              <Link
                to="/login"
                className="w-full flex justify-center items-center gap-2 px-5 py-3.5 rounded-xl text-sm font-bold text-white bg-blush-500 hover:bg-blush-600 shadow-md hover:shadow-lg transition-all focus:outline-none focus:ring-2 focus:ring-blush-400"
              >
                Sign in <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          ) : !token ? (
            <div className="space-y-6">
              <div
                role="alert"
                className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3 text-sm text-amber-900"
              >
                <AlertCircle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
                <span>
                  This reset link is not valid. It may have expired or already been used — request a new one.
                </span>
              </div>
              <Link
                to="/forgot-password"
                className="w-full flex justify-center items-center gap-2 px-5 py-3.5 rounded-xl text-sm font-bold text-white bg-blush-500 hover:bg-blush-600 shadow-md hover:shadow-lg transition-all focus:outline-none focus:ring-2 focus:ring-blush-400"
              >
                <MailCheck className="h-4 w-4" /> Send me a new link
              </Link>
            </div>
          ) : (
            <>
              {error && (
                <div
                  role="alert"
                  className="mb-6 p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3 text-sm text-amber-900"
                >
                  <AlertCircle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
                  <div>
                    <span>{error}</span>
                    <Link
                      to="/forgot-password"
                      className="mt-2 block font-semibold text-blush-600 hover:text-blush-700 underline"
                    >
                      Send me a new link
                    </Link>
                  </div>
                </div>
              )}

              <form className="space-y-6" onSubmit={handleSubmit} noValidate>
                <div>
                  <label htmlFor="new-password" className="block text-sm font-semibold text-slate-700 mb-1.5">
                    New password
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Lock className="h-5 w-5 text-slate-400" />
                    </div>
                    <input
                      id="new-password"
                      name="new-password"
                      type="password"
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      disabled={saving}
                      className="pl-10 block w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blush-500 focus:border-blush-500 outline-none text-base sm:text-sm transition-all bg-slate-50/50 disabled:opacity-60"
                      placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="confirm-password" className="block text-sm font-semibold text-slate-700 mb-1.5">
                    Confirm new password
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Lock className="h-5 w-5 text-slate-400" />
                    </div>
                    <input
                      id="confirm-password"
                      name="confirm-password"
                      type="password"
                      autoComplete="new-password"
                      value={confirm}
                      onChange={(e) => setConfirm(e.target.value)}
                      disabled={saving}
                      className="pl-10 block w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blush-500 focus:border-blush-500 outline-none text-base sm:text-sm transition-all bg-slate-50/50 disabled:opacity-60"
                      placeholder="Type it again"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="w-full flex justify-center items-center gap-2 px-5 py-3.5 border border-transparent rounded-xl text-sm font-bold text-white bg-blush-500 hover:bg-blush-600 shadow-md hover:shadow-lg transition-all focus:outline-none disabled:bg-slate-300 disabled:shadow-none"
                >
                  {saving ? (
                    <>
                      <div className="h-5 w-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Saving…
                    </>
                  ) : (
                    <>
                      Save new password <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </form>

              <div className="mt-6 border-t border-slate-100 pt-5">
                <Link
                  to="/login"
                  className="flex justify-center items-center gap-2 text-sm font-semibold text-slate-500 hover:text-blush-600 transition-colors py-2"
                >
                  Back to sign in
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
