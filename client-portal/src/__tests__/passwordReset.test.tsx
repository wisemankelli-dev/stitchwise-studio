/**
 * The two password-reset pages, and the way in from the Login page.
 *
 * What the owner can be asked about, and what these tests pin:
 *   - /forgot-password takes an email and posts it to /api/auth/forgot-password,
 *   - it then shows the neutral "If an account exists…" sentence — the same
 *     words for an address with an account and one without, because the server
 *     answers both the same way and the page must not add anything to it,
 *   - a refusal (too many requests, no email service) is shown as itself and the
 *     form stays so the customer can try again,
 *   - /reset-password reads ?token= from the hash query, posts {token, password}
 *     to /api/auth/reset-password,
 *   - a link the server refuses shows the server's own sentence,
 *   - a successful reset says the password changed and links to /login,
 *   - Login carries a "Forgot password?" link.
 *
 * Hermetic: fetch is stubbed, nothing leaves the test.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { ForgotPassword } from '../pages/ForgotPassword';
import { ResetPassword, tokenFromHash } from '../pages/ResetPassword';
import { Login } from '../pages/Login';
import { AuthProvider } from '../contexts/AuthContext';

/** A Response-like object good enough for the two api methods. */
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const NEUTRAL =
  'If an account exists for that email, a link to reset the password is on its way. ' +
  'Check your inbox, including the spam folder.';

let calls: { url: string; body: any }[] = [];

/**
 * Stubs fetch for the whole module: the api client probes /health when it is
 * constructed, so every request that is not one of the two reset endpoints is
 * answered as unreachable.
 */
function stubFetch(handler: (url: string) => unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith('/auth/forgot-password') || href.endsWith('/auth/reset-password')) {
        calls.push({ url: href, body: init?.body ? JSON.parse(String(init.body)) : null });
        return handler(href);
      }
      throw new Error('offline');
    }),
  );
}

/** The api client is a singleton, so the stubbed fetch has to exist first. */
beforeEach(() => {
  calls = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const renderForgot = () =>
  render(
    <MemoryRouter initialEntries={['/forgot-password']}>
      <Routes>
        <Route path="/forgot-password" element={<ForgotPassword />} />
      </Routes>
    </MemoryRouter>,
  );

const renderReset = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/login" element={<p>sign in page</p>} />
        <Route path="/forgot-password" element={<p>forgot page</p>} />
      </Routes>
    </MemoryRouter>,
  );

describe('Forgot password page', () => {
  it('posts the email and shows the neutral message', async () => {
    stubFetch(() => reply(200, { ok: true, message: NEUTRAL }));
    renderForgot();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: '  kelli@example.com  ' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send reset link/i }));

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/auth/forgot-password');
    // The address is trimmed before it leaves the page.
    expect(calls[0].body).toEqual({ email: 'kelli@example.com' });

    const shown = screen.getByRole('status').textContent ?? '';
    expect(shown).toContain('If an account exists for that email');
    expect(shown).not.toMatch(/no account|not found|unknown|doesn't exist/i);
    // The form is gone; only the answer and the way back remain.
    expect(screen.queryByLabelText('Email Address')).toBeNull();
    expect(screen.getByRole('link', { name: /Back to sign in/i })).toBeTruthy();
  });

  it('gives the same answer for an address with no account', async () => {
    // The server answers 200 with the same body for every address; the page
    // must show exactly that, with nothing appended that hints otherwise.
    stubFetch(() => reply(200, { ok: true, message: NEUTRAL }));
    renderForgot();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'stranger@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send reset link/i }));

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());
    // The answer leads with the server's sentence, word for word.
    const shown = screen.getByRole('status').textContent ?? '';
    expect(shown.startsWith(NEUTRAL)).toBe(true);
    expect(shown).not.toMatch(/no account|not found|unknown|doesn't exist/i);
  });

  it('shows a refusal as itself and keeps the form to try again', async () => {
    stubFetch(() =>
      reply(429, { error: 'Too many reset requests. Please try again later.' }),
    );
    renderForgot();

    fireEvent.change(screen.getByLabelText('Email Address'), {
      target: { value: 'kelli@example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Send reset link/i }));

    const alert = await waitFor(() => screen.getByRole('alert'));
    expect(alert.textContent).toContain('Too many reset requests. Please try again later.');
    expect(screen.getByLabelText('Email Address')).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('Reset password page', () => {
  it('reads the token from the hash query and posts it with the new password', async () => {
    stubFetch(() => reply(200, { ok: true, message: 'Your password has been changed. Sign in with your new password.' }));
    renderReset('/reset-password?token=tok_abc123');

    fireEvent.change(screen.getByLabelText('New password'), {
      target: { value: 'a-good-password' },
    });
    fireEvent.change(screen.getByLabelText('Confirm new password'), {
      target: { value: 'a-good-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Save new password/i }));

    await waitFor(() => expect(screen.getByRole('status')).toBeTruthy());

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/auth/reset-password');
    expect(calls[0].body).toEqual({ token: 'tok_abc123', password: 'a-good-password' });

    const shown = screen.getByRole('status').textContent ?? '';
    expect(shown).toMatch(/password has been changed/i);

    const signIn = screen.getByRole('link', { name: /Sign in/i });
    expect(signIn.getAttribute('href')).toBe('/login');
  });

  it('shows the server sentence for a bad or used link', async () => {
    const serverWords =
      'This reset link is not valid. It may have expired or already been used — request a new one.';
    stubFetch(() => reply(400, { error: serverWords }));
    renderReset('/reset-password?token=spent_token');

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-good-password' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'a-good-password' } });
    fireEvent.click(screen.getByRole('button', { name: /Save new password/i }));

    const alert = await waitFor(() => screen.getByRole('alert'));
    expect(alert.textContent).toContain(serverWords);
    // The form stays, and there is a way to ask for a fresh link.
    expect(screen.getByLabelText('New password')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Send me a new link/i })).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the password rule the server enforces', async () => {
    stubFetch(() =>
      reply(400, {
        error: 'Validation failed',
        details: [{ path: ['password'], message: 'Password must be at least 8 characters' }],
      }),
    );
    renderReset('/reset-password?token=tok_abc123');

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'longenough' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'longenough' } });
    fireEvent.click(screen.getByRole('button', { name: /Save new password/i }));

    const alert = await waitFor(() => screen.getByRole('alert'));
    expect(alert.textContent).toContain('Password must be at least 8 characters');
  });

  it('refuses a mismatched confirmation without a request', async () => {
    stubFetch(() => reply(200, { ok: true, message: 'changed' }));
    renderReset('/reset-password?token=tok_abc123');

    fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-good-password' } });
    fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'a-different-one' } });
    fireEvent.click(screen.getByRole('button', { name: /Save new password/i }));

    const alert = await waitFor(() => screen.getByRole('alert'));
    expect(alert.textContent).toMatch(/don't match/i);
    expect(calls).toHaveLength(0);
  });

  it('offers a new link when the URL carries no token', () => {
    stubFetch(() => reply(200, { ok: true, message: 'changed' }));
    renderReset('/reset-password');

    expect(screen.getByRole('alert').textContent).toMatch(/not valid/i);
    const newLink = screen.getByRole('link', { name: /Send me a new link/i });
    expect(newLink.getAttribute('href')).toBe('/forgot-password');
    expect(screen.queryByLabelText('New password')).toBeNull();
  });

  it('reads a token out of a full hash the way the email writes it', () => {
    expect(tokenFromHash('#/reset-password?token=abc123')).toBe('abc123');
    expect(tokenFromHash('#/reset-password?token=a%2Bb%3D')).toBe('a+b=');
    expect(tokenFromHash('#/reset-password')).toBe('');
    expect(tokenFromHash('')).toBe('');
  });
});

describe('Login page', () => {
  it('offers a way to the forgot-password page next to the password field', () => {
    stubFetch(() => reply(200, { ok: true }));
    render(
      <AuthProvider>
        <MemoryRouter initialEntries={['/login']}>
          <Routes>
            <Route path="/login" element={<Login />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>,
    );

    const link = screen.getByRole('link', { name: /Forgot password\?/i });
    expect(link.getAttribute('href')).toBe('/forgot-password');
    // It sits with the password field, not somewhere else on the page.
    const passwordField = screen.getByLabelText('Password');
    const passwordBlock = passwordField.closest('div')?.parentElement;
    expect(passwordBlock?.contains(link)).toBe(true);
  });
});
