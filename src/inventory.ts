/**
 * The personal data processing inventory (kişisel veri işleme envanteri): what Emanet processes,
 * about whom, why, on which legal ground, who receives it, where it is kept and for how long. It
 * is the base for the VERBİS entry and the retention and destruction policy (KVKK destruction
 * by-law, art. 5). Written in Turkish, as both are.
 *
 * This is a draft from the product as built. Every legal ground marked with a question number is
 * open in claude/EMANET_LEGAL_PACK.md and needs the lawyer. Periods that come from a setting are
 * read live, so the inventory can't drift from what the cron does.
 */
import { readSettings, type SettingKey } from './settings';

export interface InventoryEntry {
  id: string;
  /** İşleme faaliyeti */
  activity: string;
  /** Veri sorumlusu (controller) or veri işleyen (processor, for a creditor's case data). */
  role: 'veri_sorumlusu' | 'veri_isleyen';
  /** İlgili kişi grupları */
  subjects: string[];
  /** Kişisel veri kategorileri, with what is in each */
  categories: string[];
  /** Özel nitelikli kişisel veri, if any */
  special: string | null;
  /** İşleme amaçları */
  purposes: string[];
  /** Hukuki sebepler (KVKK m.5, m.6) */
  grounds: string[];
  /** Questions in the legal pack that decide this entry (e.g. "B5"). */
  open: string[];
  /** Alıcı veya alıcı grupları */
  recipients: string[];
  /** Yurt dışına aktarım */
  abroad: string;
  /** Saklama: a sentence, with {days} filled from `setting` when there is one. */
  retention: { text: string; setting?: SettingKey };
  /** İmha yöntemi */
  destruction: string;
}

const CLOUDFLARE =
  'Cloudflare, Inc. (barındırma, veri işleyen; Avrupa Birliği veri merkezleri, EU yetki alanı)';
const ABROAD_CF =
  'Var: veriler Cloudflare’in AB veri merkezlerinde tutulur (KVKK m.9; standart sözleşme ve Kurula bildirim gerekir).';

export const INVENTORY: readonly InventoryEntry[] = [
  {
    id: 'agent_application',
    activity: 'Saha görevlisi başvurusu, kimlik doğrulama ve uygunluk değerlendirmesi',
    role: 'veri_sorumlusu',
    subjects: ['Görevli adayları', 'Görevliler'],
    categories: [
      'Kimlik: ad soyad, T.C. kimlik numarası (şifreli; tek hesap kontrolü için anahtarlı özeti), doğum yılı',
      'İletişim: e-posta, cep telefonu, adres, il',
      'Finans: IBAN, vergi profili, vergi kimlik numarası (varsa); bunlar için değişiklik talepleri ve sonuçları',
      'Hukuki işlem: sözleşme, aydınlatma ve rıza kabulleri (sürüm, metin özeti, zaman, dil)',
      'Belgeler: nüfus kaydı, yerleşim yeri belgesi, sürücü belgesi, vergi levhası, banka belgesi (ekip istediğinde)',
      'Değerlendirme: kimlik doğrulama sonuçları, ekip notları, uyarılar',
      'Görüntülü görüşme: önerilen saat, adayın yanıtı ve yazdığı uygun zaman (görüntü kaydı tutulmaz)',
    ],
    special:
      'Ceza mahkûmiyeti ve güvenlik tedbirleri (adli sicil kaydı): yalnızca sonucu (temiz / kayıt var / uyuşmazlık) tutulur; belge karar kaydedilince silinir, arşive alınmaz.',
    purposes: [
      'Başvurunun değerlendirilmesi ve kimliğin doğrulanması',
      'Bir kişinin tek hesap açmasının sağlanması',
      'Görevli sözleşmesinin kurulması ve ifası',
    ],
    grounds: [
      'm.5/2-c: sözleşmenin kurulması veya ifası',
      'm.5/2-ç: hukuki yükümlülük (T.C. kimlik numarası, ödeme belgeleri için)',
      'm.6: açık rıza (adli sicil kaydı)',
    ],
    open: ['B5', 'B6', 'B7', 'B8', 'G28', 'G29'],
    recipients: [
      'Nüfus ve Vatandaşlık İşleri Genel Müdürlüğü (kimlik numarası doğrulaması, açıksa)',
      '2earl kimlik hizmeti (login.2earl.com: hesap ve oturum)',
      CLOUDFLARE,
    ],
    abroad: `${ABROAD_CF} login.2earl.com Almanya’dan işletilir (B9).`,
    retention: {
      text: 'Hesap sürdükçe. Ekibin istediği belgeler karar kaydedilince silinir. Hesap silinince veya silme talebi karşılanınca veriler çalışan sistemden çıkar; şifreli bir kopya mühürlü arşivde {days} gün tutulup kendiliğinden yok edilir (F19–F27).',
      setting: 'erasure_archive_days',
    },
    destruction:
      'Veritabanından silme; dosyaların depodan (R2) silinmesi ve kaydı; arşiv kopyasının şifreli yükünün süre sonunda yok edilmesi.',
  },
  {
    id: 'field_work',
    activity: 'Araç arama, görülme bildirimi ve teslimin kanıtlanması',
    role: 'veri_sorumlusu',
    subjects: [
      'Görevliler',
      'Fotoğrafta görünebilecek üçüncü kişiler',
      'Araç kullanıcıları (plaka üzerinden)',
    ],
    categories: [
      'Konum: görülme anının koordinatları, doğruluk payı, cihaz saati',
      'Görsel: araç fotoğrafı ve fotoğraf bilgileri (EXIF zaman ve konum); polis ve çekici tutanakları, yediemin makbuzu (kişileri adlandırabilir)',
      'İşlem güvenliği: üstlenme geçmişi, adres görüntüleme kayıtları',
    ],
    special: null,
    purposes: [
      'Teslimin doğrulanması ve ücretin hak edilmesi',
      'Alacaklıya teslimin belgelenmesi',
      'Kötüye kullanımın ve sahte bildirimin önlenmesi',
    ],
    grounds: [
      'm.5/2-c: sözleşmenin ifası',
      'm.5/2-e: bir hakkın tesisi, kullanılması veya korunması',
      'm.5/2-f: meşru menfaat (sahteciliğin önlenmesi)',
    ],
    open: ['A1', 'A2'],
    recipients: ['Aracı yediemine teslim edilen alacaklı (teslim belgeleri)', CLOUDFLARE],
    abroad: ABROAD_CF,
    retention: {
      text: 'Teslim kanıtı {days} gün (ticari kayıt süresi). Teslimle sonuçlanmayan aramanın fotoğrafları ayrı ayarla, daha kısa sürede silinir (failed_claim_evidence_days).',
      setting: 'evidence_retention_days',
    },
    destruction:
      'Dosyaların depodan (R2) silinmesi; fotoğrafın özeti yeniden kullanımı önlemek için kalır.',
  },
  {
    id: 'payouts',
    activity: 'Görevli ödemeleri, ekstreler ve muhasebe kayıtları',
    role: 'veri_sorumlusu',
    subjects: ['Görevliler'],
    categories: [
      'Kimlik: ad soyad, T.C. kimlik numarası (şifreli)',
      'Finans: IBAN, ödeme tutarları, kesintiler, banka referansı',
    ],
    special: null,
    purposes: ['Ücretin ödenmesi', 'Muhasebe ve vergi kayıtlarının tutulması'],
    grounds: ['m.5/2-c: sözleşmenin ifası', 'm.5/2-ç: hukuki yükümlülük (VUK 253, TTK 82)'],
    open: ['B8'],
    recipients: ['Ödemeyi yapan banka', 'Mali müşavir / denetim (gerektiğinde)', CLOUDFLARE],
    abroad: ABROAD_CF,
    retention: {
      text: 'İlgili yılın sonundan başlayarak 10 yıl (TTK 82; VUK 253 beş yıl). Silme talebi bu kayıtları kapsamaz.',
    },
    destruction:
      'Süre sonunda veritabanından silme. Otomatik silme henüz yok: ilk kayıtlar 2036’dan önce dolmaz.',
  },
  {
    id: 'case_data',
    activity: 'Alacaklıların gönderdiği araç dosyalarının işlenmesi',
    role: 'veri_isleyen',
    subjects: ['Borçlular (dolaylı)', 'Araç kullanıcıları'],
    categories: [
      'Araç: plaka, şasi numarası, marka, model, yıl, renk',
      'Adres: aracın bulunabileceği yerler (adres, koordinat, not), il ve ilçe',
      'Hukuki işlem: icra dairesi, dosya numarası, şerh tarihi, dayanak',
      'Alacaklının özel alanları',
    ],
    special: null,
    purposes: ['Alacaklının talimatıyla aracın bulunması ve yediemine teslimi'],
    grounds: [
      'Veri sorumlusu alacaklıdır; Emanet onun talimatıyla ve hizmet sözleşmesiyle işler (B4).',
    ],
    open: ['A3', 'B4', 'B12'],
    recipients: [
      'Aracı üstlenen görevli (adres yalnızca üstlenme süresince ve kaydedilerek)',
      CLOUDFLARE,
    ],
    abroad: ABROAD_CF,
    retention: {
      text: 'Dosya kapandıktan {days} gün sonra adres, koordinat, not ve özel alanlar silinir; il ve ilçe raporlar için kalır. Dosya kaydının kendisi (plaka, icra bilgisi) için süre belirlenmedi (B11).',
      setting: 'place_retention_days',
    },
    destruction: 'Alanların boşaltılması (kayıt kalır, adres bilgisi geri getirilemez).',
  },
  {
    id: 'partner_onboarding',
    activity: 'Kurumsal müşteri başvurusu, sözleşme ve belgeler',
    role: 'veri_sorumlusu',
    subjects: ['Şirket yetkilileri', 'Şirket iletişim kişileri', 'Kurumsal kullanıcılar'],
    categories: [
      'Kimlik ve iletişim: ad soyad, unvan, e-posta, telefon',
      'Belgeler: imza sirküleri, vergi levhası, ticaret sicil kayıtları (kişileri adlandırır)',
      'Hukuki işlem: sözleşme kabulü (sürüm, özet, zaman)',
    ],
    special: null,
    purposes: ['Müşterinin doğrulanması', 'Hizmet sözleşmesinin kurulması ve ifası'],
    grounds: [
      'm.5/2-c: sözleşmenin kurulması veya ifası',
      'm.5/2-f: meşru menfaat (dolandırıcılığın önlenmesi)',
    ],
    open: ['D16'],
    recipients: [CLOUDFLARE, '2earl kimlik hizmeti (kullanıcı hesapları)'],
    abroad: ABROAD_CF,
    retention: {
      text: 'Müşteri belgeleri ticari kayıt süresince ({days} gün). Müşteri olmayan şirketin belgeleri ayrı ayarla daha kısa sürede silinir (abandoned_onboarding_days).',
      setting: 'evidence_retention_days',
    },
    destruction: 'Dosyaların depodan (R2) silinmesi ve kaydı; veritabanından silme.',
  },
  {
    id: 'invitation_requests',
    activity: 'Web sitesinden davet talebi',
    role: 'veri_sorumlusu',
    subjects: ['Talep eden kişiler'],
    categories: ['Kimlik ve iletişim: ad soyad, e-posta, telefon, şirket adı, talep notu'],
    special: null,
    purposes: ['Talebin değerlendirilmesi ve yanıtlanması', 'Kötüye kullanımın önlenmesi'],
    grounds: ['m.5/2-c: sözleşme öncesi', 'm.5/2-f: meşru menfaat'],
    open: [],
    recipients: [`${CLOUDFLARE}; Cloudflare Turnstile (bot denetimi)`],
    abroad: ABROAD_CF,
    retention: { text: 'Karardan sonra {days} gün.', setting: 'invitation_request_days' },
    destruction: 'Veritabanından silme; kaydı tutulur.',
  },
  {
    id: 'support',
    activity: 'Destek talepleri',
    role: 'veri_sorumlusu',
    subjects: ['Görevliler', 'Kurumsal kullanıcılar'],
    categories: ['Yazışma içeriği ve ekleri', 'İletişim: e-posta', 'Değerlendirme puanı'],
    special: 'Kişinin kendiliğinden yazdığı her şey olabilir; ekip özel nitelikli veri istemez.',
    purposes: ['Sorunun çözülmesi', 'Hizmet kalitesinin ölçülmesi'],
    grounds: ['m.5/2-c: sözleşmenin ifası', 'm.5/2-f: meşru menfaat'],
    open: [],
    recipients: [CLOUDFLARE],
    abroad: ABROAD_CF,
    retention: { text: 'Talep kapandıktan {days} gün sonra.', setting: 'support_retention_days' },
    destruction: 'Talep, mesajlar ve eklerin silinmesi; kaydı tutulur.',
  },
  {
    id: 'privacy_requests',
    activity: 'İlgili kişi başvuruları (KVKK m.11, m.13)',
    role: 'veri_sorumlusu',
    subjects: ['Başvuru yapan ilgili kişiler'],
    categories: ['Kimlik ve iletişim', 'Başvurunun konusu, karar ve gerekçesi'],
    special: null,
    purposes: ['Başvurunun süresinde yanıtlanması ve ispatı'],
    grounds: ['m.5/2-ç: hukuki yükümlülük', 'm.5/2-e: bir hakkın korunması'],
    open: ['B11'],
    recipients: [CLOUDFLARE],
    abroad: ABROAD_CF,
    retention: { text: 'Süre belirlenmedi (B11).' },
    destruction: 'Belirlenmedi.',
  },
  {
    id: 'security_logs',
    activity: 'Denetim, erişim ve hata kayıtları',
    role: 'veri_sorumlusu',
    subjects: ['2earl personeli', 'Görevliler', 'Kurumsal kullanıcılar'],
    categories: [
      'İşlem güvenliği: hesap kimliği, yapılan işlem, konusu, zaman (denetim kaydı, günlük mühürlü)',
      'Hata kayıtları: yalnızca olay ve hata adı (kişisel veri içermez)',
      'E-posta teslim sorunları: ulaşılamayan adres, hata kodu, sayısı (son hatadan 90 gün sonra ya da adrese bir e-posta ulaşınca silinir)',
      'Oturum: oturum çerezi (en çok 30 gün)',
    ],
    special: null,
    purposes: ['Veri güvenliğinin sağlanması (m.12)', 'Kötüye kullanımın tespiti', 'İspat'],
    grounds: ['m.5/2-ç: hukuki yükümlülük (m.12)', 'm.5/2-f: meşru menfaat'],
    open: ['B11'],
    recipients: [CLOUDFLARE],
    abroad: ABROAD_CF,
    retention: {
      text: 'Denetim kaydı şu an süresiz ve değiştirilemez tutulur (B11: bir üst süre belirlenmeli). Hata kayıtları {days} gün; oturumlar en çok 30 gün.',
      setting: 'ops_keep_days',
    },
    destruction: 'Hata kayıtları ve oturumlar veritabanından silinir.',
  },
];

/** Technical and administrative measures (m.12), as built; the same for every entry. */
export const MEASURES: readonly string[] = [
  'T.C. kimlik numarası ve arşiv kopyaları uygulama anahtarıyla şifreli; kimlik numarası tek hesap kontrolü için anahtarlı özetle aranır',
  'Personel girişi ikinci doğrulama (2FA) ile; yetkiler rol bazlı ve her istekte yeniden okunur',
  'Adres bilgisi yalnızca aracı üstlenen görevliye, üstlenme süresince ve her görüntüleme kaydedilerek gösterilir',
  'Her personel kararı ve kişisel veri görüntülemesi değiştirilemez denetim kaydında; kayıt günlük mühürlenir ve mühür ayrı, kilitli bir depoya kopyalanır',
  'Dosyalar türü doğrulanarak alınır ve ayrı, korumalı bir alandan sunulur',
  'Saklama süresi dolan veriler zamanlanmış görevle silinir; her imha kaydedilir',
  'Yasal saklama zorunluluğu (dava, inceleme) için kayıt bazında silme engeli',
  'Hata kayıtlarında kişisel veri tutulmaz',
];

export interface ResolvedEntry extends Omit<InventoryEntry, 'retention'> {
  retention: string;
  retention_days: number | null;
}

/** The inventory with each period read from the settings in force. */
export async function processingInventory(db: D1Database): Promise<{
  entries: ResolvedEntry[];
  measures: readonly string[];
}> {
  const settings = await readSettings(db);
  return {
    entries: INVENTORY.map((entry) => {
      const days = entry.retention.setting ? settings[entry.retention.setting] : null;
      return {
        ...entry,
        retention: entry.retention.text.replace('{days}', days === null ? '' : String(days)),
        retention_days: days,
      };
    }),
    measures: MEASURES,
  };
}
