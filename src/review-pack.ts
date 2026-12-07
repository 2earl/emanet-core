/**
 * What the lawyer and the accountant are asked to confirm before the first customer
 * (docs/DESIGN.md §13), as one pack each: the texts or the set-up in force, with versions and
 * digests, the questions still open, and the sign-offs it leads to. Emanet Merkez prints it; the
 * reviewer signs the last page; staff record the sign-off for the version printed. A changed text
 * is a new version, so a pack printed before it no longer matches and must be printed again.
 */
import {
  AGREEMENT_VERSION,
  agreementDigest,
  agreementText,
  consentText,
  noticeText,
} from './agent-agreement';
import { CONTRACT_VERSION, renderContract, type ContractParty, type Provider } from './contract';
import { provider } from './provider';
import {
  ACCOUNTING_VERSION,
  PRIVACY_VERSION,
  readiness,
  SIGNOFFS,
  type ReadinessCheck,
  type SignoffKey,
} from './readiness';
import { readSettings, type SettingKey } from './settings';
import { TAX_RULES, type TaxClass } from './tax';

export type Reviewer = 'lawyer' | 'accountant';

/** Text in both languages; Turkish is the binding one for the contracts. */
export interface Bi {
  en: string;
  tr: string;
}

export interface PackDocument {
  key: string;
  title: Bi;
  version: string;
  /** SHA-256 of the binding text, as a signature records it. */
  sha256: string;
  /** False while the version is still marked as a draft. */
  final: boolean;
  /** The binding (Turkish) text, section by section. */
  sections: { title: string; paragraphs: string[] }[];
}

export interface PackStep {
  key: string;
  title: Bi;
  /** What the reviewer looks at and decides, in a sentence or two. */
  what: Bi;
  /** Where in Merkez it lives, if anywhere. */
  href: string | null;
}

export interface ReviewPack {
  reviewer: Reviewer;
  /** The steps to go through, in order. */
  steps: PackStep[];
  documents: PackDocument[];
  /** Facts to confirm: label, value. */
  facts: { label: Bi; value: string }[];
  /** For the accountant: each tax class, its document and its rate in force. */
  tax_classes: {
    class: TaxClass;
    document: string;
    kdv: boolean;
    basis: string | null;
    rate_bp: number;
  }[];
  /** For the accountant: partners and the VAT share each withholds. */
  partners: { legal_name: string; kind: string; kdv_withholding_tenths: number }[];
  questions: Bi[];
  /** The sign-offs this pack leads to, with their state. */
  signoffs: ReadinessCheck[];
  provider: Provider | null;
}

/** A customer no one is: the contract's blanks, shown as blanks. */
const BLANK: ContractParty = {
  legalName: '[Müşteri ticaret unvanı]',
  address: '[Müşteri adresi]',
  taxOffice: '[Vergi dairesi]',
  vkn: '[VKN]',
  mersis: null,
  kep: null,
  signatoryName: '[Yetkili]',
  signatoryTitle: '[Unvan]',
  billingEmail: '[Fatura e-postası]',
  operationsName: '[Operasyon sorumlusu]',
  operationsEmail: '[Operasyon e-postası]',
  operationsPhone: '[Telefon]',
};

const draft = (version: string) => /draft|taslak/i.test(version);

const LAWYER_STEPS: PackStep[] = [
  {
    key: 'send',
    title: { en: 'Send the pack', tr: 'Paketi gönderin' },
    what: {
      en: 'Print this pack (or save it as PDF) and send it to the lawyer. It holds the service agreement, the agent agreement with its privacy notice and consent, and the open questions.',
      tr: 'Bu paketi yazdırın (ya da PDF olarak kaydedin) ve avukata gönderin. İçinde hizmet sözleşmesi, görevli sözleşmesi ile aydınlatma metni ve açık rıza metni, bir de açık sorular var.',
    },
    href: null,
  },
  {
    key: 'service_agreement',
    title: { en: 'Service agreement with companies', tr: 'Kurumlarla hizmet sözleşmesi' },
    what: {
      en: 'Is it enforceable as an online acceptance, are liability, withdrawal duty (24 hours, also for standing cases), confidentiality (Banking Law 73) and the data processing terms right?',
      tr: 'Elektronik onayla kurulması geçerli mi; sorumluluk, 24 saatlik geri çekme yükümlülüğü (süresi dolmaz dosyalar dahil), sır saklama (Bankacılık Kanunu 73) ve veri işleme hükümleri doğru mu?',
    },
    href: null,
  },
  {
    key: 'agent_agreement',
    title: {
      en: 'Agent agreement, notice and consent',
      tr: 'Görevli sözleşmesi, aydınlatma ve rıza',
    },
    what: {
      en: 'Is the agent an independent contractor, not an employee? Are the tax clause, the criminal-record consent (KVKK 6) and the notice (KVKK 10) sound?',
      tr: 'Görevli bağımsız hizmet sağlayıcı mı, işçi sayılma riski var mı? Vergi maddesi, adli sicil açık rızası (KVKK m.6) ve aydınlatma metni (KVKK m.10) yerinde mi?',
    },
    href: null,
  },
  {
    key: 'privacy',
    title: { en: 'Privacy arrangements', tr: 'Kişisel veri düzeni' },
    what: {
      en: 'The processing inventory, retention periods and transfers (Cloudflare, mail) as Emanet runs them. Needed for VERBİS and the notices.',
      tr: 'Emanet’in işlediği şekliyle kişisel veri envanteri, saklama süreleri ve aktarımlar (Cloudflare, e-posta). VERBİS kaydı ve aydınlatma metinleri için gerekir.',
    },
    href: '/privacy/inventory',
  },
  {
    key: 'final',
    title: { en: 'Final texts', tr: 'Son metinler' },
    what: {
      en: 'Changes the lawyer asks for are made by the developer; then the texts are published as final (the "draft" mark goes) and a new pack is printed. Sign-offs on a draft don’t open the gate.',
      tr: 'Avukatın istediği değişiklikleri geliştirici yapar; sonra metinler son hâliyle yayımlanır (“taslak” ibaresi kalkar) ve paket yeniden yazdırılır. Taslağa verilen onay kapıyı açmaz.',
    },
    href: null,
  },
  {
    key: 'record',
    title: { en: 'Record the sign-offs', tr: 'Onayları kaydedin' },
    what: {
      en: 'When the lawyer has signed the last page of the final pack, record each sign-off below with their name. It holds for the version printed.',
      tr: 'Avukat son paketin son sayfasını imzaladığında her onayı aşağıda adıyla kaydedin. Onay, yazdırılan sürüm için geçerlidir.',
    },
    href: null,
  },
];

const ACCOUNTANT_STEPS: PackStep[] = [
  {
    key: 'send',
    title: { en: 'Send the pack', tr: 'Paketi gönderin' },
    what: {
      en: 'Print this pack (or save it as PDF) and send it to the accountant, with docs/ACCOUNTING.md if they want the long form.',
      tr: 'Bu paketi yazdırın (ya da PDF olarak kaydedin) ve mali müşavire gönderin; ayrıntısını isterse muhasebe rehberini de ekleyin.',
    },
    href: null,
  },
  {
    key: 'company',
    title: { en: 'Company details', tr: 'Şirket bilgileri' },
    what: {
      en: 'The name, tax office, tax number and MERSİS that go on every invoice and gider pusulası.',
      tr: 'Her faturada ve gider pusulasında yer alan unvan, vergi dairesi, VKN ve MERSİS.',
    },
    href: '/settings#g-company',
  },
  {
    key: 'agents',
    title: { en: 'Paying agents', tr: 'Görevli ödemeleri' },
    what: {
      en: 'For each tax class: which document, whether VAT is added, which GVK 94 article and rate. Change a rate in Settings (Money) before signing if it is wrong.',
      tr: 'Her vergi sınıfı için: hangi belge, KDV eklenir mi, GVK 94’ün hangi bendi ve oranı. Yanlış bir oran varsa onaydan önce Ayarlar’da (Para) değiştirin.',
    },
    href: '/settings#g-money',
  },
  {
    key: 'vat',
    title: { en: 'VAT and KDV tevkifatı', tr: 'KDV ve KDV tevkifatı' },
    what: {
      en: 'The VAT rate on our invoices and on agents’ documents, the share each partner withholds (banks 5/10 by default, code 616), and the yearly limit below which no tevkifat applies.',
      tr: 'Faturalarımızdaki ve görevli belgelerindeki KDV oranı, her kurumun uyguladığı tevkifat oranı (bankalarda varsayılan 5/10, kod 616) ve altında tevkifat uygulanmayan yıllık sınır.',
    },
    href: '/partners',
  },
  {
    key: 'journal',
    title: { en: 'Journal and deadlines', tr: 'Yevmiye ve süreler' },
    what: {
      en: 'The accounts each event books, when the withholding is declared (month of delivery: hesaben ödeme), and the deadlines: invoice within 7 days, withholding return on the 26th, VAT return on the 28th.',
      tr: 'Her olayın hangi hesaplara kaydedildiği, stopajın hangi ay beyan edildiği (teslim ayı: hesaben ödeme) ve süreler: fatura 7 gün içinde, muhtasar ayın 26’sına, KDV beyannamesi 28’ine kadar.',
    },
    href: '/money/accounting',
  },
  {
    key: 'record',
    title: { en: 'Record the sign-off', tr: 'Onayı kaydedin' },
    what: {
      en: 'When the accountant has signed the last page, record the sign-off below with their name. Changing how money is booked makes a new version and asks again.',
      tr: 'Mali müşavir son sayfayı imzaladığında onayı aşağıda adıyla kaydedin. Paranın kaydedilme biçimi değişirse yeni sürüm olur ve onay yeniden istenir.',
    },
    href: null,
  },
];

const LAWYER_QUESTIONS: Bi[] = [
  {
    en: 'Can an agent who works often for Emanet be treated as an employee (Labour Law 4857, SGK)? What in the agreement and in practice keeps them independent?',
    tr: 'Emanet için sık çalışan bir görevli işçi sayılabilir mi (4857 sayılı Kanun, SGK)? Sözleşmede ve uygulamada bağımsızlığı ne korur?',
  },
  {
    en: 'Standing cases never expire. Is the 24-hour withdrawal duty, with the company liable for harm, enough to protect agents and Emanet from a wrongful seizure after a debt is settled?',
    tr: 'Süresi dolmaz dosyalar hiç kapanmaz. Borç kapandıktan sonra hatalı yakalamaya karşı 24 saatlik geri çekme yükümlülüğü ve kurumun zarardan sorumluluğu görevliyi ve Emanet’i korumaya yeter mi?',
  },
  {
    en: 'Does keeping a standing case open without re-confirmation fit KVKK’s principle of keeping data only as long as needed (KVKK 4)?',
    tr: 'Süresi dolmaz bir dosyanın yeniden teyit edilmeden açık kalması KVKK’nın “gerektiği süre kadar saklama” ilkesine (m.4) uygun mu?',
  },
  {
    en: 'Is electronic acceptance enough for the service agreement, or do banks need a wet-ink or qualified e-signature (TBK 14–15)?',
    tr: 'Hizmet sözleşmesi için elektronik onay yeterli mi, yoksa bankalar ıslak imza ya da nitelikli e-imza mı ister (TBK m.14–15)?',
  },
  {
    en: 'Which privacy arrangements must be registered in VERBİS before the first agent?',
    tr: 'İlk görevliden önce VERBİS’e hangi kayıtlar girilmeli?',
  },
];

const ACCOUNTANT_QUESTIONS: Bi[] = [
  {
    en: 'Confirm the five withholding rates and articles, in particular GVK 94/2-b for people not registered for tax against 94/13-d for the esnaf-exempt.',
    tr: 'Beş stopaj oranını ve bendini onaylayın; özellikle vergi mükellefi olmayanlar için GVK 94/2-b ile esnaf muafları için 94/13-d ayrımı.',
  },
  {
    en: 'At what yearly amount should an unregistered agent be asked to register for tax (the warning limit in Settings)? Can regular payments become wages (GVK 61)?',
    tr: 'Mükellef olmayan bir görevliden yılda hangi tutarın üstünde vergi kaydı açması istenmeli (Ayarlar’daki uyarı sınırı)? Düzenli ödemeler ücret (GVK 61) sayılabilir mi?',
  },
  {
    en: 'Hesaben ödeme: we credit the agent (320) at delivery and declare the withholding for that month. Or should we accrue to 381 until payment?',
    tr: 'Hesaben ödeme: görevliyi teslimde alacaklandırıyor (320) ve stopajı o ay beyan ediyoruz. Yoksa ödemeye kadar 381’de mi tahakkuk etmeli?',
  },
  {
    en: 'Which non-bank partner kinds (asset management, leasing, law firms) withhold VAT, and at what share?',
    tr: 'Banka dışı kurum türlerinden (varlık yönetim, finansal kiralama, hukuk bürosu) hangileri KDV tevkifatı yapar, hangi oranda?',
  },
  {
    en: 'KDV tevkifatı limit: we compare each monthly invoice’s total with VAT to the year’s limit (12,000 TL in 2026). Or does the bank’s framework agreement make the whole contract one transaction, so tevkifat applies to every invoice (set the limit to 0)?',
    tr: 'KDV tevkifatı sınırı: her aylık faturanın KDV dahil toplamını yılın sınırıyla (2026’da 12.000 TL) karşılaştırıyoruz. Yoksa bankayla çerçeve sözleşme tek işlem mi sayılır ve her faturada tevkifat mı uygulanır (sınırı 0 yapın)?',
  },
  {
    en: 'Gider pusulası: a signed paper copy for every payment, or is e-Gider pusulası better for us?',
    tr: 'Gider pusulası: her ödeme için imzalı kâğıt nüsha mı, yoksa e-Gider pusulası mı daha uygun?',
  },
  {
    en: 'Stamp duty on the service agreement and the agent agreement, which carry no fixed amount?',
    tr: 'Belli para içermeyen hizmet sözleşmesi ve görevli sözleşmesi damga vergisine tabi mi?',
  },
];

export async function reviewPack(
  db: D1Database,
  reviewer: Reviewer,
  hasPiiKey: boolean,
): Promise<ReviewPack> {
  const [company, settings, state] = await Promise.all([
    provider(db),
    readSettings(db),
    readiness(db, hasPiiKey),
  ]);
  const mine = (Object.keys(SIGNOFFS) as SignoffKey[]).filter(
    (key) => SIGNOFFS[key].by === reviewer,
  );
  const signoffs = state.checks.filter((check) => (mine as string[]).includes(check.key));
  if (reviewer === 'lawyer') {
    const contract = await renderContract(BLANK, null, 14, company);
    const agreement = agreementText('tr');
    const notice = noticeText('tr');
    return {
      reviewer,
      steps: LAWYER_STEPS,
      documents: [
        {
          key: 'legal_service_agreement',
          title: { en: 'Service agreement', tr: 'Hizmet sözleşmesi' },
          version: CONTRACT_VERSION,
          sha256: contract.sha256,
          final: !draft(CONTRACT_VERSION),
          sections: contract.sections,
        },
        {
          key: 'legal_agent_agreement',
          title: {
            en: 'Agent agreement, privacy notice and consent',
            tr: 'Görevli sözleşmesi, aydınlatma metni ve açık rıza',
          },
          version: AGREEMENT_VERSION,
          sha256: await agreementDigest(),
          final: !draft(AGREEMENT_VERSION),
          sections: [
            { title: agreement.title, paragraphs: [agreement.intro] },
            ...agreement.sections,
            { title: notice.title, paragraphs: [notice.intro] },
            ...notice.sections,
            { title: 'Açık rıza', paragraphs: [consentText('tr')] },
          ],
        },
      ],
      facts: [
        {
          label: { en: 'Privacy arrangements, version', tr: 'Kişisel veri düzeni, sürüm' },
          value: PRIVACY_VERSION,
        },
        {
          label: { en: 'Re-confirmation period by default', tr: 'Varsayılan yeniden teyit süresi' },
          value: '14',
        },
      ],
      tax_classes: [],
      partners: [],
      questions: LAWYER_QUESTIONS,
      signoffs,
      provider: company,
    };
  }
  const { results: partners } = await db
    .prepare('SELECT legal_name, kind, kdv_withholding_tenths FROM partners ORDER BY legal_name')
    .all<{ legal_name: string; kind: string; kdv_withholding_tenths: number }>();
  const bp = (key: SettingKey) => settings[key];
  const pct = (value: number) => `%${(value / 100).toLocaleString('tr-TR')}`;
  return {
    reviewer,
    steps: ACCOUNTANT_STEPS,
    documents: [],
    facts: [
      {
        label: { en: 'Accounting set-up, version', tr: 'Muhasebe kurgusu, sürüm' },
        value: ACCOUNTING_VERSION,
      },
      { label: { en: 'VAT on our invoices', tr: 'Faturalarımızda KDV' }, value: pct(bp('kdv_bp')) },
      {
        label: {
          en: 'VAT agents registered for VAT add',
          tr: 'KDV mükellefi görevlinin eklediği KDV',
        },
        value: pct(bp('agent_kdv_bp')),
      },
      {
        label: {
          en: 'Invoice within (days of delivery, VUK 231/5)',
          tr: 'Fatura süresi (teslimden itibaren gün, VUK 231/5)',
        },
        value: String(bp('invoice_days')),
      },
      {
        label: { en: 'Withholding return due', tr: 'Muhtasar beyan ve ödeme' },
        value: 'İzleyen ayın 26’sı (tatile denk gelirse ilk iş günü, VUK 18)',
      },
      {
        label: { en: 'VAT return due', tr: 'KDV beyan ve ödeme' },
        value: 'İzleyen ayın 28’i (tatile denk gelirse ilk iş günü, VUK 18)',
      },
      {
        label: {
          en: 'KDV tevkifatı only above (VAT included, KDV GUT I/C-2.1.3.4.1)',
          tr: 'KDV tevkifatı yalnızca bu tutarın üstünde (KDV dahil, KDV GUT I/C-2.1.3.4.1)',
        },
        value:
          bp('kdv_withholding_min_kurus') > 0
            ? `${(bp('kdv_withholding_min_kurus') / 100).toLocaleString('tr-TR')} TL`
            : 'Sınır yok',
      },
      {
        label: {
          en: 'Yearly warning for gider-pusulası payments',
          tr: 'Gider pusulasıyla ödemede yıllık uyarı sınırı',
        },
        value:
          bp('unregistered_yearly_limit_kurus') > 0
            ? `${(bp('unregistered_yearly_limit_kurus') / 100).toLocaleString('tr-TR')} TL`
            : 'Yok (belirleyin)',
      },
      {
        label: { en: 'Withholding declared for', tr: 'Stopajın beyan edildiği ay' },
        value: 'Teslim ayı (hesaben ödeme, GVK 94)',
      },
      { label: { en: 'Kept for (years)', tr: 'Saklama (yıl, VUK 253 / TTK 82)' }, value: '10' },
    ],
    tax_classes: (Object.keys(TAX_RULES) as TaxClass[]).map((key) => ({
      class: key,
      document: TAX_RULES[key].document,
      kdv: TAX_RULES[key].kdv,
      basis: TAX_RULES[key].basis,
      rate_bp: bp(TAX_RULES[key].rate),
    })),
    partners,
    questions: ACCOUNTANT_QUESTIONS,
    signoffs,
    provider: company,
  };
}
