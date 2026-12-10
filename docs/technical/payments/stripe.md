# Stripe Integration

## Overview

MyHelper uses Stripe for all payment processing:
- **Subscriptions**: Monthly billing for Basic and Pro plans
- **Deposits**: One-time payments for appointment deposits
- **Customer Portal**: Self-service billing management

## Environment Variables

**Najpierw utwardzenie, potem klucz.** Nie ustawiaj `STRIPE_SECRET_KEY` na żadnym hostingu, także na preview, przed scaleniem PR utwardzającego strażnika płatności (decyzja #634/#636: strażnik wywołań płatności po całym `src`, fail-closed dla nierozwiązanych importów, `require`, log `error` przy opłaconej sesji przy zamkniętym zakupie). Dopóki zakup planu jest zamknięty (`isPlanPurchaseOpen()` = false), klucz nie otwiera sprzedaży: checkout odpowiada 409 `PURCHASE_CLOSED`.

```env
STRIPE_SECRET_KEY=sk_test_...
NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
STRIPE_PRICE_BASIC=price_...
STRIPE_PRICE_PRO=price_...
```

## Subscription Plans

| Plan | Features | Stripe Price ID |
|------|----------|-----------------|
| **Basic** | Salon management, bookings, clients, reports (no AI) | `STRIPE_PRICE_BASIC` |
| **Pro** | Everything in Basic + AI voice, business, content assistants | `STRIPE_PRICE_PRO` |

## Key Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/subscriptions/plans` | GET | List available plans |
| `/api/subscriptions/current` | GET | Current salon subscription |
| `/api/subscriptions/checkout` | POST | Create Stripe Checkout session |
| `/api/subscriptions/webhook` | POST | Handle Stripe webhooks |
| `/api/subscriptions/change-plan` | PUT | Upgrade/downgrade |
| `/api/subscriptions/cancel` | POST | Cancel subscription |
| `/api/subscriptions/payments` | GET | Payment history |
| `/api/subscriptions/portal` | POST | Open Stripe Customer Portal |

`/api/subscriptions/current`: the UI decides on Pro features only from `effectivePlanSlug` (computed by `getCurrentPlan`, the same function as the server-side Pro gates), while `plan` describes the stored plan for the plan card.

## Webhook Events

Handle these Stripe events:
- `checkout.session.completed` - Activate subscription after payment
- `customer.subscription.updated` - Plan changes
- `customer.subscription.deleted` - Cancellation
- `invoice.payment_succeeded` - Renewal confirmation
- `invoice.payment_failed` - Failed payment notification
- `charge.refunded` - Full refund of a plan payment (withdrawal, terms 14.3) cancels the subscription immediately and ends access now (`currentPeriodEnd` cut to the refund time, read-only panel, new purchase allowed); partial refund only logged; `customer.subscription.deleted` without a refund keeps the paid period. A late or retried `invoice.paid` on a subscription ended in Stripe by the full-refund cancel (`cancellation_details.comment = "full_refund"`, set by the app) extends the period at most to its `ended_at` (never `canceled_at`), so it does not restore a plan ended by a full refund; each such cut logs `PAID_PERIOD_CAPPED_AT_ENDED` (ids and period dates only). A subscription ended without that mark (end of dunning, cancel in the Stripe dashboard) keeps the full paid period, as before; when the invoice period runs past `ended_at` it logs `PAID_PERIOD_AFTER_ENDED_NO_REFUND_MARK` (ids and dates only) — check manually in Stripe whether a refund was made and end access by hand if so. Natural end and `cancel_at_period_end` keep the full paid period. Full refunds of a plan are made on an active subscription, never after a manual cancel

## Opłacona sesja przy zamkniętym zakupie

W logach pojawia się błąd `Paid subscription checkout while plan purchase is closed — refund and contact the salon` (poziom `error`, z `src/lib/subscription-confirmation.ts`, wspólny dla `/api/subscriptions/confirm` i webhooka Stripe). Znaczy to, że Stripe pobrał opłatę za plan w czasie, gdy regulamin mówi, że w pilotażu opłat nie pobieramy (`src/lib/legal/content/terms.ts`). Aplikacja i tak zapisuje subskrypcję i płatność, żeby nie zgubić śladu pieniędzy. Log zawiera tylko identyfikatory sesji, salonu i planu, kwotę i walutę, bez danych osobowych. Jedna płatność może dać kilka takich wpisów (potwierdzenie i webhook wołają tę samą funkcję, a Stripe ponawia webhook): kilka wpisów z tym samym `sessionId` to jeden incydent.

Co robimy:

1. **Kto reaguje.** Właściciel: Ethan (CTO). Ryan (CRCO) w kopii od pierwszej wiadomości. Zdarzenie traktujemy jak incydent P1 zgodności z regulaminem, nie jak zwykły błąd techniczny.
2. **Zwrot w 24 godziny.** W panelu Stripe po `sessionId` z logu znajdujemy płatność, zwracamy całą kwotę i anulujemy subskrypcję Stripe od razu (bez czekania na koniec okresu). W aplikacji przywracamy salonowi stan sprzed zakupu.
3. **Wiadomość do salonu w 24 godziny** od pojawienia się logu, z adresu wsparcia: że opłata została pobrana przez pomyłkę, że zwróciliśmy całą kwotę i kiedy pieniądze wrócą na konto, że plan salonu się nie zmienia. Bez obietnic terminu sprzedaży planów.
4. **Wpis incydentu.** Data, `sessionId`, salon, kwota, godzina zwrotu i wysłania wiadomości oraz przyczyna (jak powstała opłacona sesja przy zamkniętym zakupie). Post-mortem i poprawka przyczyny w pełnym procesie płatności (Leo, Ethan, Ryan).

## Security

- Always verify webhook signatures using `STRIPE_WEBHOOK_SECRET`
- Never log sensitive payment data
- Use Stripe Customer Portal for PCI-compliant billing management
- Store only Stripe customer/subscription IDs in the database

## Testing

Use Stripe test mode with test API keys from https://dashboard.stripe.com/test/apikeys
