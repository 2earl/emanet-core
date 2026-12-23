# Accounting and tax

How Emanet books money and what Turkish tax law wants for it. The rates are settings in Emanet
Merkez (Money group): the defaults below were researched in November 2026, and the accountant
(mali müşavir) confirms each before the first real payment. Nothing here is legal or tax advice.

## Two contracts, two directions

- **Sales.** 2earl sells partners (banks, asset management companies) a service and invoices it:
  e-Fatura, or e-Arşiv to a buyer not on e-Fatura. Since 1 January 2026 every invoice is
  electronic, whatever the amount (VUK Genel Tebliği 509, as changed by 573). The e-invoice is
  issued by the GİB integrator; Emanet keeps the data and the number.
- **Purchases.** 2earl buys agents' services. Money for a partner is never collected on an agent's
  behalf (Law 6493).

## Payments to agents: document, VAT and withholding

An agent states a tax profile and, within it, a regime (Saha, "Vergi durumu"). Together they make
the payout's tax class, fixed when the fee is booked (`src/tax.ts`).

| Class | Who | Document | VAT | Income-tax withholding (default) |
|---|---|---|---|---|
| `non_taxpayer` | Not registered for tax | Gider pusulası, issued by 2earl on payment (VUK 234) | No | GVK 94/2-b, 20 % |
| `esnaf_exempt` | Holds an esnaf muafiyeti belgesi (GVK 9) | Gider pusulası | No | GVK 94/13-d (other services), 10 % |
| `commercial` | Sole trader, commercial earnings | Agent's e-Fatura / e-Arşiv | Added, 20 % | None |
| `professional` | Sole trader, serbest meslek | Agent's e-SMM | Added, 20 % | GVK 94/2-b, 20 % |
| `company` | A company | Agent's e-Fatura | Added, 20 % | None |

- The fee shown to the agent is **before VAT**; withholding is on that fee. An agent registered
  for VAT adds VAT on their document and 2earl pays it, then deducts it (191).
- An agent's own document is required before the payout can be ordered (`agent_document_missing`).
  The agent enters its number and date in Saha, or staff do in Merkez; the GİB format is
  three characters, the year and nine digits.
- A gider pusulası is numbered `GP-<year>-<000001>` once: when staff prepare and email it, or
  else on the day of payment. A prepared one keeps its number and date when the payment is marked as
  sent. Merkez prints it with the agent's name, ID number and address. e-Gider pusulası is not mandatory for 2earl as of
  November 2026 (only for groups GİB notified); the paper form is signed by the agent.

## The journal

| Event | Entry |
|---|---|
| Delivery confirmed | 740 fee / 320.agent fee − withholding / 360 withholding |
| Agent's document entered | 191 VAT / 320.agent VAT |
| Invoice issued | 120.partner total / 600 net / 391 VAT − VAT withheld by the buyer |
| Partner pays | 102 / 120.partner |
| Payout sent | 320.agent / 102 |

- **When the withholding is declared.** Crediting the fee to the agent's account (320) at delivery
  is "hesaben ödeme" in GVK 94, so the withholding is declared for the month of delivery, not of
  payment. The month view's withholding return (muhtasar) groups by that month, due on the 26th of
  the next; the VAT return (KDV-1) on the 28th. A deadline on a weekend or fixed public holiday moves
  to the next working day (VUK 18); religious holidays are not in the calendar, check them. This is the conservative reading: never late. Alternative for the accountant: accrue
  to 381 at delivery and move to 320 on payment.
- **KDV tevkifatı.** Banks are "belirlenmiş alıcılar" (KDV GUT I/C-2.1.3.1/b) and withhold 5/10 of
  the VAT on services not listed elsewhere ("diğer hizmetler", I/C-2.1.3.2.13, e-invoice code 616).
  No tevkifat when the invoice's total with VAT does not exceed the year's VUK 232 invoice limit
  (I/C-2.1.3.4.1; 12,000 TL in 2026; setting `kdv_withholding_min_kurus`, update each January).
  Each partner has a tevkifat share in tenths
  (banks start at 5, others at 0; staff change it on the partner page). The invoice shows the full
  VAT; the partner pays net + VAT − the withheld part, and that part is the buyer's to declare.
  Whether asset management companies (VYŞ) are belirlenmiş alıcılar is for the accountant.

## The accountant's month (Merkez, Muhasebe)

Invoices with tevkifat, receipts, payments with their documents, the journal, the withholding
return by article and rate, the VAT return's inputs (sales VAT, the part buyers withheld, VAT on
agents' documents) and payouts waiting for an agent's document. Each is a CSV.

- Form Ba/Bs: abolished from September 2024 (VUK Genel Tebliği 565); nothing to produce.
- Retention: books and documents five years (VUK 253), ten under the Commercial Code (TTK 82):
  Emanet keeps ten.

## What is owed (Merkez, top of Muhasebe; src/dues.ts)

An estimate from the journal, for every month since the first booking; the filed return decides.

| Tax | Code | Amount | Last day |
|---|---|---|---|
| Withholding (muhtasar) | 0003 | 360 booked in the month + stamp duty on the return | 26th of the next month |
| VAT (KDV-1) | 0015 | 391 − 191 − VAT carried in + stamp duty on the return | 28th of the next month |
| Provisional corporate tax | 0033 | 25 % of (600 − 740) for the year so far, less earlier quarters | 17th of the second month after the quarter |

- Law 7566 (Resmî Gazete, 19 December 2025) brought back the fourth quarter's provisional return.
- Stamp duty per return is a setting (`return_stamp_vat_kurus`, `return_stamp_withholding_kurus`;
  791.00 and 949.70 TL in 2026) and changes every January. It isn't included for provisional tax.
- Not included, because Emanet doesn't know them: costs and input VAT booked elsewhere (so VAT and
  provisional tax are upper bounds), social security, staff pay, stamp duty on contracts, late fees.
- Staff mark a tax as paid with the real amount once its period is over (`tax_payments`). That is
  not a journal entry: the accountant books it.
- Agents' fees not sent yet are shown beside the taxes, by status.

## Open questions for the accountant

1. Confirm the five withholding rates and the GVK articles, in particular 94/2-b for people not
   registered for tax (occasional independent work) against 94/13-d for the esnaf-exempt.
2. Could regular work for Emanet by an unregistered agent be treated as wages (GVK 61) with social
   security? At what volume should we ask an agent to register?
3. Hesaben ödeme at delivery (320) or accrual to 381 until payment?
4. Tevkifat share for each non-bank partner kind (VYŞ, leasing, law firms).
5. Gider pusulası: is a signed paper copy needed for every payment, or is the agent's electronic
   acceptance enough? Should we move to e-Gider pusulası?
6. Stamp duty (damga vergisi) on the partner contract and the agent agreement, which carry no fixed
   amount.
7. KDV tevkifatı limit: per monthly invoice (as built), or is a bank's framework agreement one
   transaction so tevkifat always applies (set the limit to 0)?
