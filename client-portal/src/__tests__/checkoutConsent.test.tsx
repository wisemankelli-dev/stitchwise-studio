/**
 * Pricing page — the checkout consent line (owner decision 2026-12-08).
 *
 * WHY THIS EXISTS
 * The owner replaced the 7-day money-back promise with a 7-day trial and "no
 * refund guarantee". In the UK and EU a consumer's 14-day right to cancel is lost
 * only where they give express consent to immediate supply and acknowledge that
 * the right is lost. Without that consent the policy is unenforceable and a
 * chargeback wins by default, so the line must be on the page, unticked, above
 * the pay button — and the pay button must not open a checkout until it is ticked.
 *
 * These pins:
 *   - both paid cards carry the consent line, unticked on load;
 *   - the retired refund promise is nowhere on the page;
 *   - clicking a paid card's button before ticking does not open a checkout and
 *     tells the buyer to tick the box;
 *   - once ticked, the button behaves normally.
 *
 * Hermetic: stubs `fetch`, no network, no database.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Pricing, CHECKOUT_CONSENT } from '../pages/Pricing';
import { AuthProvider } from '../contexts/AuthContext';

function renderPricing() {
  return render(
    <MemoryRouter>
      <AuthProvider>
        <Pricing />
      </AuthProvider>
    </MemoryRouter>,
  );
}

/** The unticked consent checkbox for a plan card. */
function consentBox(container: HTMLElement, planId: string): HTMLInputElement {
  const box = container.querySelector<HTMLInputElement>(`input[data-checkout-consent="${planId}"]`);
  if (!box) throw new Error(`no consent checkbox for "${planId}"`);
  return box;
}

describe('pricing page — checkout consent', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ tier: 'Hobbyist' }) }),
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('shows the consent line unticked on both paid cards', async () => {
    const { container } = renderPricing();

    await waitFor(() => {
      expect(container.textContent).toContain('Pro Crafter');
    });

    expect(CHECKOUT_CONSENT).toMatch(/14-day right to cancel no longer applies\.$/);
    expect(screen.getAllByText(CHECKOUT_CONSENT)).toHaveLength(2);
    expect(consentBox(container, 'Pro Crafter').checked).toBe(false);
    expect(consentBox(container, 'Design Studio').checked).toBe(false);
  });

  it('sells the 7-day trial and promises no refund on the page', async () => {
    const { container } = renderPricing();

    await waitFor(() => {
      expect(container.textContent).toContain('Pro Crafter');
    });

    const text = container.textContent ?? '';
    expect(text).not.toMatch(/full refund/i);
    expect(text).not.toMatch(/7-day/i);
    expect(text).not.toMatch(/money-back/i);
    // The trial is live on both Stripe payment links (12-10), so the page sells it.
    expect(text).toContain('7 days free, then billed monthly · cancel any time');
    expect(text).toContain('not charged until day 8');
  });

  it('will not open a checkout until the consent is ticked', async () => {
    const { container } = renderPricing();

    await waitFor(() => {
      expect(container.querySelectorAll('a[href^="https://buy.stripe.com/"]')).toHaveLength(2);
    });

    const proCard = consentBox(container, 'Pro Crafter').closest('.rounded-3xl') as HTMLElement;
    const proLink = proCard.querySelector('a[href^="https://buy.stripe.com/"]') as HTMLAnchorElement;

    expect(proLink.getAttribute('aria-disabled')).toBe('true');

    // jsdom reports dispatchEvent's return value: false means preventDefault ran.
    const allowed = fireEvent.click(proLink);
    expect(allowed).toBe(false);
    expect(screen.getByRole('alert')).toHaveTextContent(/tick the box above/i);

    fireEvent.click(consentBox(container, 'Pro Crafter'));

    expect(consentBox(container, 'Pro Crafter').checked).toBe(true);
    expect(proLink.getAttribute('aria-disabled')).toBe('false');
    expect(fireEvent.click(proLink)).toBe(true);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
