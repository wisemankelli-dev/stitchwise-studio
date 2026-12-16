import { useState, type ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { PolicyLinks } from '../components/PolicyLinks';
import { api, type ContactField } from '../services/api';

/**
 * Public policy pages: /refunds, /terms, /privacy, /contact.
 *
 * Copy is owner-decided and must stay verbatim (source of truth:
 * /home/team/shared/trial/TRIAL-SPEC.md for the /refunds page, which the owner
 * retitled "Trial & refunds" on 2026-12-08 when she replaced the 7-day money-back
 * promise with the trial; the other pages come from
 * /home/team/shared/site-policies/POLICY-COPY.md). These pages are public — they
 * are NOT behind ProtectedRoute, so anyone (including a payment reviewer who is
 * not signed in) can read them. `__tests__/policyPages.test.tsx` pins the copy,
 * the routes and the footer line.
 */

interface PolicyLayoutProps {
  title: string;
  children: ReactNode;
}

const PolicyLayout: React.FC<PolicyLayoutProps> = ({ title, children }) => (
  <div className="bg-floral-soft min-h-screen py-16 px-6 lg:px-8">
    <div className="max-w-3xl mx-auto">
      <div className="text-center mb-10">
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-blush-50 text-blush-700 mb-4">
          <ShieldCheck className="h-3 w-3" />
          StitchWise Studio
        </span>
        <h1 className="text-4xl font-extrabold tracking-tight text-slate-800 sm:text-5xl">{title}</h1>
      </div>

      <div className="bg-white rounded-3xl border border-blush-100 shadow-sm p-8 sm:p-10 space-y-6 text-sm text-slate-600 leading-relaxed">
        {children}
      </div>

      <PolicyLinks className="mt-8" />
    </div>
  </div>
);

interface SectionProps {
  lead?: string;
  children: ReactNode;
}

const Section: React.FC<SectionProps> = ({ lead, children }) => (
  <p>
    {lead && <strong className="font-semibold text-slate-800">{lead}</strong>} {children}
  </p>
);

export const Refunds: React.FC = () => (
  <PolicyLayout title="Trial & refunds">
    <h2 className="text-lg font-bold text-slate-800">Free to start — and no money-back guarantee.</h2>
    <Section lead="Starting a plan.">
      You can use StitchWise Studio free: the Hobbyist plan costs nothing, with 2 generations a day and 10 a
      month. Pro Crafter and Design Studio are paid plans, billed monthly by card through Stripe.
    </Section>
    <Section lead="Trials.">
      Both paid plans start with 7 days free. Your card is collected at checkout and is not charged until day
      8 — cancel before the trial ends and you are never charged. Cancel after the trial and the month you
      have paid for runs to its end; the next payment is stopped.
    </Section>
    <Section lead="Cancelling, and refunds on a paid month.">
      You can cancel at any time. Cancelling stops the next payment, and the month you have already paid for
      runs to its end. Once a month has been charged we do not refund it — there is no money-back guarantee.
    </Section>
    <Section lead="Patterns.">
      Patterns from the Pattern Library are one-off purchases, and a trial does not apply to them. Patterns are
      delivered to your account — nothing is posted or emailed. If a pattern doesn&apos;t arrive, or isn&apos;t
      the pattern you paid for, we fix it or refund it.
    </Section>
    <Section>
      Refunds go back to the card you paid with through Stripe; how quickly it shows on your statement depends
      on your bank.
    </Section>
    <Section>
      To reach us about a pattern, email us at the address on the{' '}
      <a href="#/contact" className="text-blush-600 hover:text-blush-700 underline">
        Contact page
      </a>{' '}
      with the email address you used at checkout and the name of the pattern.
    </Section>
  </PolicyLayout>
);

export const Terms: React.FC = () => (
  <PolicyLayout title="Terms of Service">
    <Section lead="What we sell.">
      StitchWise Studio sells digital embroidery, quilt-block and collage patterns, and provides a
      browser-based tool for designing them. Everything is digital. Nothing is shipped.
    </Section>
    <Section lead="Receiving a pattern.">
      You do not need an account to pay. You do need one to receive a pattern: log in, or create an account,
      using the same email address you used at checkout, and the pattern appears in your account. A pattern you
      have bought stays in your account.
    </Section>
    <Section lead="Plans and allowances.">
      The Hobbyist plan is free. Paid plans are billed monthly. Each generation uses one unit of your
      plan&apos;s allowance, including designs you draw yourself rather than generating from a prompt. Current
      plans, prices and allowances are listed on the{' '}
      <a href="#/pricing" className="text-blush-600 hover:text-blush-700 underline">
        Pricing page
      </a>
      .
    </Section>
    <Section lead="Your work and your images.">
      You keep ownership of the patterns you create and the images you upload. You are responsible for having
      the right to use any image you upload — please do not upload artwork that belongs to someone else.
    </Section>
    <Section lead="What you make is yours.">
      Patterns and designs you buy or create here are tools, not claims on your work. Whatever you make with
      them — the finished quilt, the stitched piece, the collage — belongs to you. Sell it, gift it, show it,
      enter it in a show. No royalty, no permission needed, no credit required. We are a tool, not a
      collaborator.
    </Section>
    <Section lead="Acceptable use.">
      Do not use StitchWise Studio to copy or redistribute other people&apos;s copyrighted artwork. The
      pattern files themselves are for your own use: you may not resell, share or redistribute a pattern
      you have bought or made here, and you may not list it as your own pattern.
    </Section>
    <Section lead="Availability.">
      We work to keep the service running, but we do not promise uninterrupted access, and features may
      change.
    </Section>
    <Section lead="Changes.">Prices and features may change. Anything you have already bought stays yours.</Section>
  </PolicyLayout>
);

export const Privacy: React.FC = () => (
  <PolicyLayout title="Privacy">
    <Section lead="What we hold.">
      Your email address and a hashed password; the patterns and projects you save; images you upload to
      convert into a pattern; and the prompts you submit for generation.
    </Section>
    <Section lead="Payments.">
      Card payments are handled by Stripe. We never see or store your card number. Stripe tells us the email
      address you paid with and the amount, so we can deliver your pattern.
    </Section>
    <Section lead="Third parties.">
      We use Google&apos;s Gemini models to generate patterns from prompts and images, so those prompts and
      images are sent to Google for that purpose. We use Stripe for payments. We do not sell your personal
      information.
    </Section>
    <Section lead="Deleting your data.">
      Email us from the address on the{' '}
      <a href="#/contact" className="text-blush-600 hover:text-blush-700 underline">
        Contact page
      </a>{' '}
      and we will delete your account and the work saved in it.
    </Section>
    <Section lead="Signing in.">We store a token in your browser so you stay signed in between visits.</Section>
  </PolicyLayout>
);

/** The address the form falls back to when the server cannot send mail. */
export const CONTACT_EMAIL = 'stitchwiseandco@gmail.com';

/** The three things the form asks for, in the order the fields appear. */
type ContactFormStatus = 'idle' | 'sending' | 'sent';

/**
 * What the page says when the server would not send the message.
 *
 * `showFallback` puts the mailto: address back in front of the visitor, because
 * a form that cannot deliver must never be a dead end.
 */
interface ContactFailure {
  message: string;
  showFallback: boolean;
}

/**
 * The Contact page.
 *
 * The form posts to /api/contact (name, email, message) and reports exactly
 * what happened: sending, sent, or one of four refusals the server can answer
 * with. The email address stays on the page either way — if the form cannot
 * work, the visitor still has a way to reach the business.
 */
export const Contact: React.FC = () => {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState<ContactFormStatus>('idle');
  const [failure, setFailure] = useState<ContactFailure | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<ContactField, string>>>({});

  const sending = status === 'sending';

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (sending) return;

    setStatus('sending');
    setFailure(null);
    setFieldErrors({});

    const result = await api.sendContactMessage({ name, email, message });

    if (result.ok) {
      setStatus('sent');
      setName('');
      setEmail('');
      setMessage('');
      return;
    }

    setStatus('idle');

    if (result.status === 400) {
      const errors = result.fieldErrors ?? {};
      setFieldErrors(errors);
      // A 400 with no field we recognise still has to say something.
      setFailure(
        Object.keys(errors).length > 0 ? null : { message: result.error, showFallback: false },
      );
      return;
    }

    if (result.status === 429) {
      setFailure({ message: 'Too many messages, try again later', showFallback: false });
      return;
    }

    if (result.status === 503) {
      setFailure({ message: "Email isn't set up yet", showFallback: true });
      return;
    }

    setFailure({ message: "Couldn't send, please email us directly", showFallback: true });
  };

  return (
    <PolicyLayout title="Contact">
      <p>
        <strong className="font-semibold text-slate-800">Email:</strong>{' '}
        <a
          href="mailto:stitchwiseandco@gmail.com"
          className="text-blush-600 hover:text-blush-700 underline font-semibold"
        >
          stitchwiseandco@gmail.com
        </a>
      </p>
      <Section>
        Tell us the email address you used at checkout and what went wrong, and we will sort it out. If you are
        writing about a pattern, the pattern name helps.
      </Section>

      {status === 'sent' ? (
        <p
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 font-semibold text-emerald-800"
        >
          Message sent — we&apos;ll reply to your email
        </p>
      ) : (
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <div>
            <label htmlFor="contact-name" className="block font-semibold text-slate-800 mb-1">
              Your name
            </label>
            <input
              id="contact-name"
              name="name"
              type="text"
              value={name}
              onChange={e => setName(e.target.value)}
              disabled={sending}
              autoComplete="name"
              className="w-full rounded-xl border border-blush-200 px-3 py-2 text-slate-800 focus:border-blush-400 focus:outline-none disabled:opacity-60"
            />
            {fieldErrors.name && (
              <p className="mt-1 text-xs font-semibold text-red-600">{fieldErrors.name}</p>
            )}
          </div>

          <div>
            <label htmlFor="contact-email" className="block font-semibold text-slate-800 mb-1">
              Your email
            </label>
            <input
              id="contact-email"
              name="email"
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              disabled={sending}
              autoComplete="email"
              className="w-full rounded-xl border border-blush-200 px-3 py-2 text-slate-800 focus:border-blush-400 focus:outline-none disabled:opacity-60"
            />
            {fieldErrors.email && (
              <p className="mt-1 text-xs font-semibold text-red-600">{fieldErrors.email}</p>
            )}
          </div>

          <div>
            <label htmlFor="contact-message" className="block font-semibold text-slate-800 mb-1">
              Message
            </label>
            <textarea
              id="contact-message"
              name="message"
              rows={6}
              value={message}
              onChange={e => setMessage(e.target.value)}
              disabled={sending}
              className="w-full rounded-xl border border-blush-200 px-3 py-2 text-slate-800 focus:border-blush-400 focus:outline-none disabled:opacity-60"
            />
            {fieldErrors.message && (
              <p className="mt-1 text-xs font-semibold text-red-600">{fieldErrors.message}</p>
            )}
          </div>

          <button
            type="submit"
            disabled={sending}
            className="inline-flex items-center justify-center rounded-xl bg-blush-600 px-5 py-2.5 font-semibold text-white hover:bg-blush-700 disabled:opacity-60"
          >
            {sending ? 'Sending…' : 'Send message'}
          </button>

          {failure && (
            <div
              role="alert"
              className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900"
            >
              <p className="font-semibold">{failure.message}</p>
              {failure.showFallback && (
                <p className="mt-1">
                  <a
                    href={`mailto:${CONTACT_EMAIL}`}
                    className="text-blush-600 hover:text-blush-700 underline font-semibold"
                  >
                    Email us at {CONTACT_EMAIL}
                  </a>
                </p>
              )}
            </div>
          )}
        </form>
      )}
    </PolicyLayout>
  );
};
