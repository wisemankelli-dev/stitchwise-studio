import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, ArrowRight, ArrowLeft, Scissors, AlertCircle, MailCheck } from 'lucide-react';
import { api } from '../services/api';

/**
 * "Forgot password?" — the page a locked-out customer lands on.
 *
 * One email field, one button. Whatever the server says, the answer is the same
 * neutral sentence, because the server gives the same answer for an address
 * that has an account and one that does not. The page shows that sentence in
 * the server's own words; it never adds "no account found".
 */
export const ForgotPassword: React.FC = () => {
  const [email, setEmail] = useState('');
  const [sending, setSending] = useState(false);
  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (sending) return;

    const address = email.trim();
    if (!address) {
      setError('Enter the email address you use for StitchWise Studio.');
      return;
    }

    setError(null);
    setSending(true);
    const result = await api.requestPasswordReset(address);
    setSending(false);

    if (result.ok) {
      setSentMessage(result.message);
      setEmail('');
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
          Forgot your password?
        </h1>
        <p className="mt-2 text-center text-sm text-slate-500">
          Enter the email address on your account and we&apos;ll send you a link to choose a new password.
        </p>
      </div>

      <div className="mt-8 sm:mx-auto sm:w-full sm:max-w-md">
        <div className="bg-white py-8 px-5 shadow-xl border border-slate-100 rounded-3xl sm:px-10">
          {sentMessage ? (
            <div role="status" className="space-y-6">
              <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-100 flex items-start gap-3">
                <MailCheck className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                <p className="text-sm text-emerald-800 leading-relaxed">{sentMessage}</p>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                The link works once and expires after 30 minutes. If it doesn&apos;t arrive, you can ask for another one.
              </p>
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={() => {
                    setSentMessage(null);
                    setError(null);
                  }}
                  className="w-full flex justify-center items-center gap-2 px-5 py-3.5 border border-blush-200 rounded-xl text-sm font-bold text-blush-700 bg-blush-50 hover:bg-blush-100 transition-all focus:outline-none focus:ring-2 focus:ring-blush-400"
                >
                  Send it again
                </button>
                <Link
                  to="/login"
                  className="flex justify-center items-center gap-2 text-sm font-semibold text-slate-500 hover:text-blush-600 transition-colors py-2"
                >
                  <ArrowLeft className="h-4 w-4" /> Back to sign in
                </Link>
              </div>
            </div>
          ) : (
            <>
              {error && (
                <div
                  role="alert"
                  className="mb-6 p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-3 text-sm text-amber-900"
                >
                  <AlertCircle className="h-5 w-5 text-amber-500 shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
              )}

              <form className="space-y-6" onSubmit={handleSubmit} noValidate>
                <div>
                  <label htmlFor="email" className="block text-sm font-semibold text-slate-700 mb-1.5">
                    Email Address
                  </label>
                  <div className="relative">
                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                      <Mail className="h-5 w-5 text-slate-400" />
                    </div>
                    <input
                      id="email"
                      name="email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      disabled={sending}
                      className="pl-10 block w-full px-4 py-3 border border-slate-200 rounded-xl focus:ring-2 focus:ring-blush-500 focus:border-blush-500 outline-none text-base sm:text-sm transition-all bg-slate-50/50 disabled:opacity-60"
                      placeholder="you@example.com"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={sending}
                  className="w-full flex justify-center items-center gap-2 px-5 py-3.5 border border-transparent rounded-xl text-sm font-bold text-white bg-blush-500 hover:bg-blush-600 shadow-md hover:shadow-lg transition-all focus:outline-none disabled:bg-slate-300 disabled:shadow-none"
                >
                  {sending ? (
                    <>
                      <div className="h-5 w-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Sending…
                    </>
                  ) : (
                    <>
                      Send reset link <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
              </form>

              <div className="mt-6 border-t border-slate-100 pt-5">
                <Link
                  to="/login"
                  className="flex justify-center items-center gap-2 text-sm font-semibold text-slate-500 hover:text-blush-600 transition-colors py-2"
                >
                  <ArrowLeft className="h-4 w-4" /> Back to sign in
                </Link>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
