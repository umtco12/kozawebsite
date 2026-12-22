export type ImprintRow = { label: string; value: string; phone: boolean; email: string; cells: string[] };
export type ImprintSection = { title: string; description: string; columns: string[]; rows: ImprintRow[] };
export type Imprint = { title: string; description: string; sections: ImprintSection[] };
export type ImprintSnapshot = { imprint: Imprint; version: string };

export const limits = { sections: 12, rows: 50, columns: 3, title: 160, description: 1000, value: 2000, email: 160 };

export function emptyRow(columns = 0): ImprintRow {
  return { label: "", value: "", email: "", phone: false, cells: Array(columns).fill("") };
}

export function imprintError(data: Imprint): { message: string; field: string } | null {
  const invalid = (field: string, message: string) => ({ field, message });
  const text = (v: unknown, max: number, required = false) =>
    typeof v === "string" && v.length <= max && (!required || !!v.trim()) && !v.includes("\0");
  const heading = (v: unknown) => text(v, limits.title, true);
  if (!heading(data?.title)) return invalid("title", "Sayfa başlığını girin.");
  if (!text(data.description, limits.description)) return invalid("description", "Sayfa açıklamasını kontrol edin.");
  if (!Array.isArray(data.sections) || !data.sections.length || data.sections.length > limits.sections)
    return invalid("title", "Künyede 1–12 bölüm bulunmalıdır.");
  for (const [i, section] of data.sections.entries()) {
    const name = (key: string) => `section-${i}-${key}`;
    if (!heading(section?.title)) return invalid(name("title"), `${i + 1}. bölümün başlığını girin.`);
    if (!text(section.description, limits.description)) return invalid(name("description"), "Bölüm açıklamasını kontrol edin.");
    if (!Array.isArray(section.columns) || section.columns.length > limits.columns)
      return invalid(name("title"), "Bölüme en fazla üç ek sütun ekleyebilirsiniz.");
    for (const [j, column] of section.columns.entries()) {
      if (!heading(column)) return invalid(name(`column-${j}`), "Ek sütun başlığını girin.");
    }
    if (!Array.isArray(section.rows) || !section.rows.length || section.rows.length > limits.rows)
      return invalid(name("title"), "Her bölümde 1–50 alan bulunmalıdır.");
    for (const [j, row] of section.rows.entries()) {
      const field = (key: string) => name(`row-${j}-${key}`);
      if (!heading(row?.label)) return invalid(field("label"), `${section.title} bölümündeki ${j + 1}. alanın adını girin.`);
      if (!text(row.value, limits.value) || typeof row.phone !== "boolean")
        return invalid(field("value"), "Alan açıklamasını kontrol edin.");
      if (row.phone && row.value.trim() && (!/^\+?[\d ().-]+$/.test(row.value.trim()) || !/\d/.test(row.value)))
        return invalid(field("value"), "Geçerli bir telefon numarası girin veya telefon bağlantısını kapatın.");
      if (!text(row.email, limits.email) || (row.email.trim() && !/^[^\s@?&#%:,;<>"]+@[^\s@?&#%:,;<>"]+\.[^\s@?&#%:,;<>"]+$/.test(row.email.trim())))
        return invalid(field("email"), "Geçerli bir e-posta adresi girin.");
      if (!Array.isArray(row.cells) || row.cells.length !== section.columns.length || row.cells.some(cell => !text(cell, limits.value)))
        return invalid(field("value"), "Ek sütunların içeriğini kontrol edin.");
    }
  }
  return null;
}

// Yalnız yayınlanacak metin alanlarını sakla. İstemciden bağlantı veya HTML şablonu alınmaz.
export function normalizeImprint(data: Imprint): Imprint {
  return {
    title: data.title.trim(), description: data.description.trim(),
    sections: data.sections.map(section => ({
      title: section.title.trim(), description: section.description.trim(), columns: section.columns.map(column => column.trim()),
      rows: section.rows.map(row => ({
        label: row.label.trim(), value: row.value.trim(), email: row.email.trim().toLowerCase(),
        phone: row.phone, cells: row.cells.map(cell => cell.trim()),
      })),
    })),
  };
}

// İlk özel kayda kadar işletmenin kendi ayarlarını kullan. Boşaltılmış alanları varsayılanlarla doldurma.
export function readImprint(settings: Record<string, string>): Imprint {
  if (settings.imprint) {
    try {
      const saved = JSON.parse(settings.imprint);
      if (!imprintError(saved)) return saved;
    } catch { /* Bozuk bir kayıt kurumsal sayfaları kullanılamaz hale getirmesin. */ }
  }
  const row = (label: string, value = "", email = "", phone = false): ImprintRow =>
    ({ label, value, email, phone, cells: [] });
  return {
    title: "Künye", description: "Koza TV'nin yayın sorumluları, yönetim yeri ve resmî iletişim bilgileri.",
    sections: [
      {
        title: "Koza TV Künye Bilgileri", description: "", columns: [],
        rows: [
          row("Yayıncı", settings.legalName),
          row("Sorumlu Yazı İşleri Müdürü", settings.responsibleManager),
          ...(settings.legalAdvisor || settings.legalAdvisorEmail
            ? [row("Hukuk Danışmanı", settings.legalAdvisor, settings.legalAdvisorEmail)] : []),
          row("Yönetim yeri", settings.address),
          row("İletişim telefonu", settings.phone, "", true),
          row("Kurumsal e-posta", "", settings.contactEmail),
          row("Koza TV kayıtlı KEP adresi", "", settings.kepAddress),
          row("Ulusal Elektronik Tebligat Sistemi", settings.uetsAddress),
        ],
      },
      {
        title: "KOZATV COM.TR KÜNYE Bilgileri", description: "", columns: [],
        rows: [
          row("KOZATV.COM.TR Genel Yayın Yönetmeni", settings.newsDirector),
          row("Yer sağlayıcı ticaret unvanı ve adresi", settings.hostingProviderInfo),
        ],
      },
    ],
  };
}
