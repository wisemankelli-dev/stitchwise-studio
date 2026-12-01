/**
 * Dashboard — "Manage Subscription" must open the real Stripe billing portal.
 *
 * Before this change the button only navigated to /pricing, so a paying
 * subscriber could never reach Stripe's own cancel/manage page. The wiring is
 * pinned here (source text) because the helper alone can pass while the button
 * still calls navigate('/pricing').
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Dashboard, resolvePortalOutcome } from '../pages/Dashboard';
import { api } from '../services/api';

vi.mock('../services/api', () => {
  const actual = vi.importActual('../services/api');
  return {
    ...(actual as object),
    api: {
      getUserProfile: vi.fn(),
      getProjects: vi.fn(),
      listCollageProjects: vi.fn(),
      listQuiltBlocks: vi.fn(),
      getMarketplaceListings: vi.fn(),
      createPortalSession: vi.fn(),
    },
  };
});

const DASHBOARD_SRC = readFileSync(resolve(process.cwd(), 'src/pages/Dashboard.tsx'), 'utf8');

function manageButtonBlocks(): string[] {
  const marker = 'onClick={handleManageSubscription}';
  const blocks: string[] = [];
  let from = 0;
  for (;;) {
    const at = DASHBOARD_SRC.indexOf(marker, from);
    if (at === -1) break;
    blocks.push(DASHBOARD_SRC.slice(Math.max(0, at - 400), at + 400));
    from = at + marker.length;
  }
  return blocks;
}

function stubLocation() {
  const original = window.location;
  const stub = { ...original, href: '' } as unknown as Location;
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: stub });
  return { stub, original };
}

describe('resolvePortalOutcome', () => {
  it('returns the Stripe URL on success', () => {
    const outcome = resolvePortalOutcome({ success: true, url: ' https://billing.stripe.com/p/session/abc ' });
    expect(outcome).toEqual({ ok: true, url: 'https://billing.stripe.com/p/session/abc' });
  });

  it('never redirects when the call failed, even if a url slipped in', () => {
    const outcome = resolvePortalOutcome({ success: false, url: 'https://billing.stripe.com/x' });
    expect(outcome.ok).toBe(false);
  });

  it('turns "no billing profile" into readable copy with no vendor jargon', () => {
    const outcome = resolvePortalOutcome({ success: false, error: 'No Stripe customer found for this user' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.message).not.toMatch(/stripe/i);
    expect(outcome.message).toMatch(/billing profile/i);
    expect(outcome.message).toContain('stitchwiseandco@gmail.com');
  });

  it('repeats a real backend failure instead of swallowing it', () => {
    const outcome = resolvePortalOutcome({ success: false, error: 'Failed to create billing portal session' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.message).toContain('Failed to create billing portal session');
  });

  it('still shows copy when there is no error message at all', () => {
    const outcome = resolvePortalOutcome(undefined);
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.message.length).toBeGreaterThan(20);
  });
});

describe('Dashboard — Manage Subscription wiring', () => {
  beforeEach(() => {
    vi.mocked(api.getUserProfile).mockResolvedValue({ subscriptionTier: 'PRO' } as never);
    vi.mocked(api.getProjects).mockResolvedValue([]);
    vi.mocked(api.listCollageProjects).mockResolvedValue([]);
    vi.mocked(api.listQuiltBlocks).mockResolvedValue([]);
    vi.mocked(api.getMarketplaceListings).mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('sends the browser to the portal url the API returns', async () => {
    const { stub, original } = stubLocation();
    try {
      vi.mocked(api.createPortalSession).mockResolvedValue({
        success: true,
        url: 'https://billing.stripe.com/p/session/live_1',
      });
      render(
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>,
      );
      const button = await screen.findByRole('button', { name: 'Manage Subscription' });
      fireEvent.click(button);
      await waitFor(() => {
        expect(api.createPortalSession).toHaveBeenCalledTimes(1);
        expect(stub.href).toBe('https://billing.stripe.com/p/session/live_1');
      });
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, writable: true, value: original });
    }
  });

  it('shows an inline error and does not navigate when the call fails', async () => {
    const { stub, original } = stubLocation();
    try {
      vi.mocked(api.createPortalSession).mockResolvedValue({
        success: false,
        error: 'Failed to create billing portal session',
      });
      render(
        <MemoryRouter>
          <Dashboard />
        </MemoryRouter>,
      );
      const button = await screen.findByRole('button', { name: 'Manage Subscription' });
      fireEvent.click(button);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain('Failed to create billing portal session');
      expect(stub.href).toBe('');
      expect((button as HTMLButtonElement).disabled).toBe(false);
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, writable: true, value: original });
    }
  });

  it('calls the portal from both paid-tier buttons, never navigate("/pricing")', () => {
    const blocks = manageButtonBlocks();
    expect(blocks).toHaveLength(2);
    for (const block of blocks) {
      expect(block).toContain('min-h-[44px]');
      expect(block).toContain('disabled={portalLoading}');
    }
    // The Hobbyist "View Plans & Upgrade" button keeps its navigate('/pricing');
    // no Manage Subscription button may use it.
    const navigatePricingCalls = DASHBOARD_SRC.match(/onClick=\{\(\) => navigate\('\/pricing'\)\}/g) ?? [];
    expect(navigatePricingCalls).toHaveLength(1);
    expect(DASHBOARD_SRC).toContain('api.createPortalSession()');
    expect(DASHBOARD_SRC).toContain('window.location.href = outcome.url');
    expect(DASHBOARD_SRC).toContain('role="alert"');
  });
});
