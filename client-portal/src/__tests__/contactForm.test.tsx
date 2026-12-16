/**
 * The public Contact page is a real form, not a mailto link.
 *
 * It posts {name, email, message} to /api/contact and must report exactly what
 * the server answered — the states the owner can be asked about:
 *   - a message is being sent (button locked, "Sending…"),
 *   - success ("Message sent — we'll reply to your email"),
 *   - 400 validation (a message under the field that caused it),
 *   - 429 rate limit ("Too many messages, try again later"),
 *   - 503 email not set up ("Email isn't set up yet") plus the mailto fallback,
 *   - 502 provider failure ("Couldn't send, please email us directly") plus the
 *     same fallback,
 * and the owner's address stays on the page in every one of those states.
 *
 * Hermetic: fetch is stubbed, nothing leaves the test.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Contact } from '../pages/Policies';

const OWNER_EMAIL = 'stitchwiseandco@gmail.com';

/** A Response-like object good enough for api.sendContactMessage. */
const reply = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

let contactCalls: { url: string; init?: RequestInit }[] = [];

/**
 * Stubs fetch for the whole module: the api client probes /health when it is
 * constructed, so every request that is not /contact is answered as unhealthy.
 */
function stubFetch(contactResponse: () => Promise<unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/contact')) {
        contactCalls.push({ url: String(url), init });
        return contactResponse();
      }
      throw new Error('offline');
    }),
  );
}

const renderContact = () => render(<MemoryRouter><Contact /></MemoryRouter>);

const fillAndSend = () => {
  fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Kelli' } });
  fireEvent.change(screen.getByLabelText('Your email'), { target: { value: 'kelli@example.com' } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'My download never arrived.' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
};

describe('Contact page — the form', () => {
  beforeEach(() => {
    contactCalls = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('offers a form and keeps the owner address on the page', () => {
    stubFetch(async () => reply(200, { ok: true }));
    renderContact();

    expect(screen.getByLabelText('Your name')).toBeTruthy();
    expect(screen.getByLabelText('Your email')).toBeTruthy();
    expect(screen.getByLabelText('Message')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeTruthy();

    const mailto = screen.getByRole('link', { name: OWNER_EMAIL });
    expect(mailto.getAttribute('href')).toBe(`mailto:${OWNER_EMAIL}`);
  });

  it('posts name, email and message to /api/contact', async () => {
    stubFetch(async () => reply(200, { ok: true }));
    renderContact();
    fillAndSend();

    await waitFor(() => expect(contactCalls).toHaveLength(1));
    expect(contactCalls[0].url).toBe('/api/contact');
    expect(contactCalls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(contactCalls[0].init?.body))).toEqual({
      name: 'Kelli',
      email: 'kelli@example.com',
      message: 'My download never arrived.',
    });
  });

  it('shows a sending state until the server answers, then success', async () => {
    let resolveSend: (value: unknown) => void = () => {};
    stubFetch(() => new Promise(resolve => { resolveSend = resolve; }));
    renderContact();
    fillAndSend();

    const button = await screen.findByRole('button', { name: 'Sending…' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByLabelText('Your name') as HTMLInputElement).disabled).toBe(true);

    resolveSend(reply(200, { ok: true }));

    expect(await screen.findByText("Message sent — we'll reply to your email")).toBeTruthy();
    // The form is replaced by the confirmation, so it cannot be sent twice.
    expect(screen.queryByRole('button', { name: /Send message|Sending/ })).toBeNull();
    expect(screen.getByRole('link', { name: OWNER_EMAIL })).toBeTruthy();
  });

  it('400 shows the server message under the field it belongs to', async () => {
    stubFetch(async () =>
      reply(400, {
        error: 'Validation failed',
        details: [
          { path: ['name'], message: 'Your name is required' },
          { path: ['email'], message: 'A valid email address is required' },
          { path: ['message'], message: 'A message is required' },
        ],
      }),
    );
    renderContact();
    fillAndSend();

    expect(await screen.findByText('Your name is required')).toBeTruthy();
    expect(screen.getByText('A valid email address is required')).toBeTruthy();
    expect(screen.getByText('A message is required')).toBeTruthy();
    // Still editable, so the visitor can fix it and send again.
    expect(screen.getByRole('button', { name: 'Send message' })).toBeTruthy();
    expect(screen.getByRole('link', { name: OWNER_EMAIL })).toBeTruthy();
  });

  it('429 says to try again later', async () => {
    stubFetch(async () => reply(429, { error: 'Too many messages sent. Please try again later.' }));
    renderContact();
    fillAndSend();

    expect(await screen.findByText('Too many messages, try again later')).toBeTruthy();
    expect(screen.queryByText(/Email us at/)).toBeNull();
    expect(screen.getByRole('link', { name: OWNER_EMAIL })).toBeTruthy();
  });

  it('503 says email is not set up and offers the mailto fallback', async () => {
    stubFetch(async () => reply(503, { error: 'Email is not configured on this server' }));
    renderContact();
    fillAndSend();

    expect(await screen.findByText("Email isn't set up yet")).toBeTruthy();
    const fallback = screen.getByRole('link', { name: `Email us at ${OWNER_EMAIL}` });
    expect(fallback.getAttribute('href')).toBe(`mailto:${OWNER_EMAIL}`);
  });

  it('502 says it could not send and offers the mailto fallback', async () => {
    stubFetch(async () => reply(502, { error: 'The email could not be sent: provider rejected' }));
    renderContact();
    fillAndSend();

    expect(await screen.findByText("Couldn't send, please email us directly")).toBeTruthy();
    const fallback = screen.getByRole('link', { name: `Email us at ${OWNER_EMAIL}` });
    expect(fallback.getAttribute('href')).toBe(`mailto:${OWNER_EMAIL}`);
  });
});
