"use client";

import { WorkflowStudio } from "./workflow-studio";
import { settingGroups } from "../../db/settings-groups.mjs";
import { ImprintEditor } from "./imprint-editor";
import "./settings-menu.css";
import { SiteSettingsPanel } from "./site-settings";
import { RedirectManager } from "./redirects";
import { AgencySources } from "./agency-sources";
import { AdSensePanel } from "./adsense-panel";
import { AdvertisingCenter } from "./advertising-center";
import { HomepageLayout } from "./homepage-layout";
import { SystemStatusPanel } from "./system-status";
import { blocksToHtml, htmlToPlainText, plainTextToHtml } from "../../db/rich-text.mjs";
import { RichEditor } from "./rich-editor";
import { coverChange, PhotoCredit, PhotoSourceField } from "../photo-source";
import { FormEvent, useCallback, useEffect, useState } from "react";

type Status = "draft" | "review" | "scheduled" | "published";
type HeadlinePosition = "left-top" | "left-bottom" | "right-top" | "right-bottom";
type HomepagePlacement = "latest" | "slider" | "side" | "below";
type Article = { id?: number; slug: string; title: string; spot: string; body: string; bodyHtml: string; blocks?: { id: string; type: string; content: string; caption?: string }[]; category: string; status: Status; workflowState?: string; assignedTo?: number | null; editVersion?: number; heroImage: string; imageAlt: string; photoSource: string; videoUrl: string; author: string; sourceName: string; sourceUrl: string; seoTitle: string; seoDescription: string; isBreaking: number; isFeatured: number; isHomepageGallery: number; homepageOrder?: number; homepagePlacement: HomepagePlacement; headlinePosition: HeadlinePosition; publishedAt?: number | null; scheduledAt?: number | string | null; agencySourceId: number | null; agencyExternalId: string; agencyCredit: string; agencyEditorialLock: number; agencyUpdatePending?: number; createdBy?: string; updatedBy?: string; updatedAt?: number };
type Stats = { total: number; published: number; draft: number; review: number; scheduled: number };
type Source = { id: number; name: string; url: string; type: string; active: number; lastCheckedAt: number | null };
type Category = { id?: number; name: string; slug: string; description: string; seoTitle: string; seoDescription: string; color: string; navOrder: number; isVisible: number; articleCount?: number };
type Media = { id: number; publicUrl: string; originalName: string; mimeType: string; sizeBytes: number; altText: string; credit: string; createdAt: number };
type MediaKind = "all" | "image" | "video";
type Role = "admin" | "publisher" | "editor" | "reporter" | "viewer";
type AdminUser = { id: number; email: string; fullName: string; role: Role; active: number; mustChangePassword: number; lastLoginAt: number | null; createdAt: number };
type Tab = "dashboard" | "studio" | "homepage" | "articles" | "editor" | "categories" | "media" | "sources" | "ads" | "adsense" | "users" | "system" | "settings" | "redirects";

const statusLabels: Record<Status, string> = { draft: "Taslak", review: "Editör incelemesi", scheduled: "Planlandı", published: "Yayında" };
const roleLabels: Record<Role, string> = { admin: "Yönetici", publisher: "Yayın Yönetmeni", editor: "Editör", reporter: "Muhabir", viewer: "Görüntüleyici" };
const adminScaleOptions = [
  { id: "small", percent: 90 },
  { id: "normal", percent: 100 },
  { id: "large", percent: 115 },
  { id: "xlarge", percent: 130 },
] as const;
const emptyArticle: Article = { slug: "", title: "", spot: "", body: "", bodyHtml: "", category: "Gündem", status: "draft", heroImage: "", imageAlt: "", photoSource: "", videoUrl: "", author: "", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 0, isHomepageGallery: 0, homepagePlacement: "latest", headlinePosition: "left-bottom", scheduledAt: null, agencySourceId: null, agencyExternalId: "", agencyCredit: "", agencyEditorialLock: 0 };

/* Arşivdeki haber zengin editörde ilk kez açıldığında içerik kaybolmaz: kayıtlı zengin gövde
   varsa o, yoksa eski blok dizisi, o da yoksa düz metin HTML'e çevrilerek yüklenir. */
function articleHtml(article: Article) {
  if (String(article.bodyHtml ?? "").trim()) return article.bodyHtml;
  return blocksToHtml(article.blocks) || plainTextToHtml(article.body);
}

const emptyCategory: Category = { name: "", slug: "", description: "", seoTitle: "", seoDescription: "", color: "#c92721", navOrder: 100, isVisible: 1 };

function relativeDate(value?: number | null) { if (!value) return "Henüz yayınlanmadı"; return new Intl.DateTimeFormat("tr-TR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }).format(value); }
function formatBytes(value: number) { if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`; return `${(value / 1024 / 1024).toFixed(1)} MB`; }
function isVideo(item: Media) { return item.mimeType.startsWith("video/"); }
function filenameTitle(value: string) { return value.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim(); }

export function AdminPanel({ currentUser }: { currentUser: AdminUser }) {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [adminScaleIndex, setAdminScaleIndex] = useState(1);
  const [articles, setArticles] = useState<Article[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [media, setMedia] = useState<Media[]>([]);
  const [mediaStats, setMediaStats] = useState({ total: 0, imageCount: 0, videoCount: 0, totalBytes: 0, quotaBytes: 10 * 1024 * 1024 * 1024 });
  const [stats, setStats] = useState<Stats>({ total: 0, published: 0, draft: 0, review: 0, scheduled: 0 });
  const [form, setForm] = useState<Article>(emptyArticle);
  const [categoryForm, setCategoryForm] = useState<Category>(emptyCategory);
  const [uploadMeta, setUploadMeta] = useState({ altText: "", credit: "" });
  const [filter, setFilter] = useState<Status | "all">("all");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [mediaPickerKind, setMediaPickerKind] = useState<"image" | "video" | null>(null);
  const [mediaLibraryKind, setMediaLibraryKind] = useState<MediaKind>("all");
  const [mediaQuery, setMediaQuery] = useState("");
  const [mediaResults, setMediaResults] = useState<Media[]>([]);
  const [mediaSearching, setMediaSearching] = useState(false);
  const [mediaSearchError, setMediaSearchError] = useState("");
  const [articleQuery, setArticleQuery] = useState("");
  const [articleResults, setArticleResults] = useState<Article[] | null>(null);
  const [articleSearching, setArticleSearching] = useState(false);
  const [archivePage, setArchivePage] = useState(1);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [archivePages, setArchivePages] = useState(1);
  const [archiveError, setArchiveError] = useState("");
  const [archiveRetry, setArchiveRetry] = useState(0);
  const [settingsGroup, setSettingsGroup] = useState(settingGroups[0]);
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [adDirty, setAdDirty] = useState(false);
  const [studioDirty, setStudioDirty] = useState(false);
  const [homepageDirty, setHomepageDirty] = useState(false);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userForm, setUserForm] = useState({ fullName: "", email: "", role: "editor" as Role, password: "" });
  const adminScale = adminScaleOptions[adminScaleIndex];
  const adminScaleStorageKey = `koza-admin-scale:${currentUser.id}`;

  useEffect(() => {
    let timer: number | undefined;
    try {
      const savedScale = window.localStorage.getItem(adminScaleStorageKey);
      const savedIndex = adminScaleOptions.findIndex((option) => option.id === savedScale);
      if (savedIndex >= 0) timer = window.setTimeout(() => setAdminScaleIndex(savedIndex), 0);
    } catch {
      // Depolama kapalıysa görünüm normal ölçekte çalışmaya devam eder.
    }
    return () => { if (timer !== undefined) window.clearTimeout(timer); };
  }, [adminScaleStorageKey]);

  const refresh = useCallback(async () => {
    const [articleResponse, sourceResponse, categoryResponse, mediaResponse, userResponse] = await Promise.all([fetch("/api/articles"), fetch("/api/sources"), fetch("/api/categories"), fetch("/api/media"), currentUser.role === "admin" ? fetch("/api/users") : Promise.resolve(null)]);
    const [articleData, sourceData, categoryData, mediaData, userData] = await Promise.all([articleResponse.json(), sourceResponse.json(), categoryResponse.json(), mediaResponse.json(), userResponse?.json() ?? Promise.resolve({ users: [] })]);
    setArticles(articleData.articles ?? []); setStats(articleData.stats ?? { total: 0, published: 0, draft: 0, review: 0, scheduled: 0 });
    setSources(sourceData.sources ?? []); setCategories(categoryData.categories ?? []); setMedia(mediaData.media ?? []); setMediaStats(mediaData.stats ?? { total: 0, imageCount: 0, videoCount: 0, totalBytes: 0, quotaBytes: 10 * 1024 * 1024 * 1024 });
    setUsers(userData.users ?? []);
  }, [currentUser.role]);

  useEffect(() => { const timer = window.setTimeout(() => refresh().catch(() => setMessage("İçerik verileri alınamadı.")), 0); return () => window.clearTimeout(timer); }, [refresh]);

  useEffect(() => {
    if (!mediaPickerKind && tab !== "media") return;
    const activeKind = mediaPickerKind ?? mediaLibraryKind;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setMediaSearching(true); setMediaSearchError("");
      try {
        const response = await fetch(`/api/media?type=${activeKind}&q=${encodeURIComponent(mediaQuery.trim())}&limit=80`, { signal: controller.signal });
        if (!response.ok) throw new Error("Medya araması yapılamadı.");
        const data = await response.json();
        setMediaResults(data.media ?? []);
      } catch (error) {
        if (!controller.signal.aborted) setMediaSearchError(error instanceof Error ? error.message : "Medya araması yapılamadı.");
      } finally {
        if (!controller.signal.aborted) setMediaSearching(false);
      }
    }, mediaQuery.trim() ? 250 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [mediaLibraryKind, mediaPickerKind, mediaQuery, tab]);

  useEffect(() => {
    if (tab !== "articles") return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setArticleSearching(true); setArchiveError("");
      try {
        const query = new URLSearchParams({ q: articleQuery.trim(), limit: "50", page: String(archivePage) });
        if (filter !== "all") query.set("status", filter);
        const response = await fetch(`/api/articles?${query}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error(response.status === 401 ? "Oturumunuz sona erdi. Yeniden giriş yapın." : "Haberler alınamadı. Lütfen yeniden deneyin.");
        const data = await response.json();
        if (controller.signal.aborted) return;
        setArticleResults(data.articles);
        setArchiveTotal(data.pagination.total); setArchivePages(data.pagination.totalPages);
        if (archivePage > data.pagination.totalPages) setArchivePage(data.pagination.totalPages);
      } catch (error) {
        if (!controller.signal.aborted) setArchiveError(error instanceof TypeError ? "Bağlantı kurulamadı. Lütfen yeniden deneyin." : error instanceof Error ? error.message : "Haberler alınamadı.");
      } finally {
        if (!controller.signal.aborted) setArticleSearching(false);
      }
    }, articleQuery.trim() ? 250 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [articleQuery, filter, archivePage, archiveRetry, articles, tab]);

  const visibleArticles = articleResults ?? [];
  const reviewQueue = articles.filter((article) => article.status === "review").slice(0, 4);
  const visibleMedia = mediaPickerKind || tab === "media" ? mediaResults : media;
  function update<K extends keyof Article>(key: K, value: Article[K]) {
    setForm((current) => ({ ...current, [key]: value }));
    if (key === "photoSource" && errors[key]) setErrors((current) => ({ ...current, [key]: "" }));
  }
  function changeCover(path: string) {
    setForm((current) => ({ ...current, ...coverChange(current, path) }));
    setErrors((current) => ({ ...current, heroImage: "", photoSource: "" }));
  }
  /* Zengin gövde ile birlikte düz metin projeksiyonu da güncellenir: arama ve en az 1 karakter
     kuralı `body` sütununu kullanır. */
  function setBodyHtml(html: string) { setForm((current) => ({ ...current, bodyHtml: html, body: htmlToPlainText(html) })); }

  useEffect(() => {
    if (!settingsDirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [settingsDirty]);

  function leaveSettings() {
    if (settingsDirty && !window.confirm("Kaydedilmemiş ayarlar var. Değişikliklerden vazgeçilsin mi?")) return false;
    setSettingsDirty(false);
    return true;
  }

  function openSettingsGroup(group: typeof settingsGroup) {
    if (group.id !== settingsGroup.id && !leaveSettings()) return;
    setSettingsGroup(group);
    window.scrollTo({ top: 0 });
  }

  function toggleSettings() {
    if (!changeTab("settings")) return;
    const expand = tab !== "settings" || !settingsExpanded;
    setSettingsExpanded(expand);
    if (expand) {
      window.scrollTo({ top: 0 });
      requestAnimationFrame(() => document.getElementById("settings-branches")?.scrollIntoView({ block: "nearest", inline: "start" }));
    }
  }

  function changeTab(next: Tab) {
    if (tab === "settings" && next !== tab && !leaveSettings()) return false;
    if ((tab === "ads" || tab === "adsense") && next !== tab && adDirty && !window.confirm("Reklamda kaydedilmemiş değişiklikler var. Bu değişiklikleri silmek istiyor musunuz?")) return false;
    if (tab === "studio" && next !== "studio" && studioDirty && !window.confirm("Haberde kaydedilmemiş değişiklikler var. Bu değişikliklerden vazgeçilsin mi?")) return false;
    if (tab === "homepage" && next !== "homepage" && homepageDirty && !window.confirm("Ana sayfa düzeninde kaydedilmemiş değişiklikler var. Bu değişikliklerden vazgeçilsin mi?")) return false;
    if (next !== "settings") setSettingsExpanded(false);
    setTab(next);
    return true;
  }
  function newArticle() { if (!changeTab("editor")) return; setForm({ ...emptyArticle, category: categories.find((category) => category.isVisible)?.name || "Gündem" }); setMediaPickerKind(null); setMediaQuery(""); setErrors({}); setMessage(""); }
  function editArticle(article: Article) { setForm({ ...article, bodyHtml: articleHtml(article), scheduledAt: article.scheduledAt ? new Date(Number(article.scheduledAt)).toISOString().slice(0, 16) : null }); setMediaPickerKind(null); setMediaQuery(""); setErrors({}); setMessage(""); setTab("editor"); }

  function openMediaPicker(kind: "image" | "video") {
    const next = mediaPickerKind === kind ? null : kind;
    setMediaPickerKind(next); setMediaQuery(""); setMediaSearchError("");
    setMediaResults(next ? media.filter((item) => isVideo(item) === (next === "video")) : []);
  }

  async function saveArticle(status: Status) {
    if (!form.heroImage.trim()) {
      setErrors({ heroImage: "Kapak fotoğrafı seçmeden haber kaydedilemez" });
      setMessage("Önce bir kapak fotoğrafı yükleyin, arşivden seçin veya hazır Son Dakika görselini kullanın.");
      return;
    }
    setSaving(true); setErrors({}); setMessage("Kaydediliyor…");
    try {
      const response = await fetch("/api/articles", { method: form.id ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...form, status }) });
      const data = await response.json();
      if (!response.ok) { setErrors(data.fields ?? {}); setMessage(data.error ?? "Haber kaydedilemedi"); return; }
      setForm(data.article); setMessage(status === "published" ? "Haber yayına alındı." : status === "review" ? "Haber editör incelemesine gönderildi." : status === "scheduled" ? "Haber planlandı." : "Taslak kaydedildi.");
    } catch {
      setMessage("Kayıt teyit edilemedi. Bağlantınızı kontrol edip tekrar deneyin.");
      return;
    } finally {
      setSaving(false);
    }
    await refresh().catch(() => setMessage("Haber kaydedildi. Güncel liste alınamadı."));
  }

  async function saveCategory(event: FormEvent) {
    event.preventDefault(); setSaving(true); setMessage("Kategori kaydediliyor…");
    const response = await fetch("/api/categories", { method: categoryForm.id ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(categoryForm) });
    const data = await response.json(); setSaving(false);
    if (!response.ok) { setMessage(data.error ?? "Kategori kaydedilemedi."); return; }
    setCategoryForm(emptyCategory); setMessage("Kategori menü ve haber editöründe güncellendi."); await refresh();
  }

  async function uploadMedia(file: File, target: "library" | "image" | "video" = "library") {
    setSaving(true); setMessage(`${file.type.startsWith("video/") ? "Video" : "Görsel"} güvenli biçimde yükleniyor…`);
    const payload = new FormData(); payload.set("file", file); payload.set("altText", target === "library" ? uploadMeta.altText : filenameTitle(file.name)); payload.set("credit", uploadMeta.credit);
    const response = await fetch("/api/media", { method: "POST", body: payload }); const data = await response.json(); setSaving(false);
    if (!response.ok) { setMessage(data.error ?? "Medya yüklenemedi."); return; }
    setMediaResults((current) => [data.media, ...current.filter((item) => item.id !== data.media.id)]);
    if (target === "image") { setForm((current) => ({ ...current, ...coverChange(current, data.media.publicUrl), imageAlt: data.media.altText || filenameTitle(file.name) })); setErrors((current) => ({ ...current, heroImage: "", photoSource: "" })); }
    if (target === "video") setForm((current) => ({ ...current, videoUrl: data.media.publicUrl }));
    if (target !== "library") setMediaPickerKind(null);
    setUploadMeta({ altText: "", credit: "" }); setMessage(`${file.name} medya kütüphanesine eklendi.`); await refresh();
  }

  async function addUser(event: FormEvent) { event.preventDefault(); setSaving(true); setMessage("Kullanıcı oluşturuluyor…"); const response = await fetch("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(userForm) }); const data = await response.json(); setSaving(false); if (!response.ok) { setMessage(data.error ?? "Kullanıcı oluşturulamadı."); return; } setUserForm({ fullName: "", email: "", role: "editor", password: "" }); setMessage("Kullanıcı oluşturuldu; ilk girişte parola değişikliği zorunlu."); await refresh(); }

  async function updateUser(id: number, changes: { role?: Role; active?: boolean }) {
    setSaving(true); setMessage("Kullanıcı güncelleniyor…");
    const response = await fetch("/api/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...changes }) });
    const data = await response.json(); setSaving(false);
    if (!response.ok) { setMessage(data.error ?? "Kullanıcı güncellenemedi."); return; }
    setMessage(changes.active === false ? "Kullanıcı pasife alındı ve oturumu kapatıldı." : changes.active === true ? "Kullanıcı yeniden aktif edildi." : "Kullanıcı rolü güncellendi."); await refresh();
  }

  async function logout() { if (tab === "settings" && !leaveSettings()) return; await fetch("/api/auth/logout", { method: "POST" }); window.location.assign("/admin/giris"); }

  function changeAdminScale(step: -1 | 1) {
    setAdminScaleIndex((current) => {
      const next = Math.max(0, Math.min(adminScaleOptions.length - 1, current + step));
      try { window.localStorage.setItem(adminScaleStorageKey, adminScaleOptions[next].id); } catch { /* Tercih saklanamasa da bu oturumda uygulanır. */ }
      return next;
    });
  }

  const canEdit = currentUser.role !== "viewer";
  const canManageOperations = currentUser.role === "admin" || currentUser.role === "publisher";
  const canPublish = currentUser.role === "admin";
  const canManageAgencyMetadata = currentUser.role === "admin" || currentUser.role === "publisher" || currentUser.role === "editor";
  const canOpenArticle = (article: Article) => canEdit && (canManageOperations || !["published", "scheduled"].includes(article.status)) && (currentUser.role !== "reporter" || article.assignedTo === currentUser.id);
  const tabs: { id: Tab; label: string; icon: string; count?: number }[] = [
    { id: "dashboard", label: "Haber Masası", icon: "▦" }, { id: "studio", label: "Yayın Stüdyosu", icon: "◆", count: stats.review }, { id: "articles", label: "Tüm Haberler", icon: "▤", count: stats.total },
    ...(currentUser.role === "admin" ? [{ id: "homepage" as Tab, label: "Ana Sayfa Düzeni", icon: "▥" }] : []),
    ...(canEdit ? [{ id: "editor" as Tab, label: "Yeni Haber", icon: "+" }, { id: "media" as Tab, label: "Medya Kütüphanesi", icon: "▧", count: mediaStats.total }] : []),
    ...(canManageOperations ? [{ id: "categories" as Tab, label: "Kategoriler", icon: "≡", count: categories.length }, { id: "sources" as Tab, label: "Kaynak Merkezi", icon: "⌁", count: sources.length }, { id: "ads" as Tab, label: "Reklam Merkezi", icon: "▰" }] : []),
    ...(currentUser.role === "admin" ? [{ id: "adsense" as Tab, label: "Google AdSense", icon: "G" }] : []),
    ...(currentUser.role === "admin" ? [{ id: "users" as Tab, label: "Kullanıcılar", icon: "♙", count: users.length }] : []),
  ];
  const technicalTabs: { id: Tab; label: string; icon: string }[] = canManageOperations ? [
    ...(currentUser.role === "admin" ? [{ id: "system" as Tab, label: "Sistem Durumu", icon: "◉" }] : []),
    { id: "redirects", label: "Adres Yönetimi", icon: "⇄" },
  ] : [];
  const title = tab === "adsense" ? "Google AdSense" : tab === "system" ? "Sistem Durumu" : tab === "settings" ? settingsGroup.label : tab === "redirects" ? "Adres ve Yönlendirme Yönetimi" : tab === "ads" ? "Reklam Merkezi" : tab === "homepage" ? "Ana Sayfa Düzeni" : tab === "dashboard" ? `Günaydın, ${currentUser.fullName.split(" ")[0]}` : tab === "studio" ? "Profesyonel Yayın Stüdyosu" : tab === "articles" ? "Haber Arşivi" : tab === "editor" ? (form.id ? "Haberi Düzenle" : "Yeni Haber Oluştur") : tab === "categories" ? "Kategori Yönetimi" : tab === "media" ? "Medya Kütüphanesi" : tab === "users" ? "Kullanıcı ve Rol Yönetimi" : "Kaynak Merkezi";

  return <main className="newsroom-shell" data-admin-scale={adminScale.id}>
    <aside className="newsroom-side"><a className="admin-logo" href="/"><img src="/koza-logo-temiz.svg" alt="Koza TV" /></a><span className="workspace-label">YAYIN OPERASYONU</span><nav aria-label="Yönetim bölümleri">{tabs.map((item) => <button className={tab === item.id ? "active" : ""} onClick={() => item.id === "editor" ? newArticle() : changeTab(item.id)} type="button" key={item.id}><i>{item.icon}</i>{item.label}{item.count !== undefined && <small>{item.count}</small>}</button>)}
      <button type="button" className={tab === "settings" ? "active" : ""} aria-expanded={settingsExpanded}
        aria-controls="settings-branches" onClick={toggleSettings}>
        <i aria-hidden="true">⚙</i>Site Ayarları<span className="settings-caret" aria-hidden="true">{settingsExpanded ? "−" : "+"}</span>
      </button>
      <div id="settings-branches" role="group" aria-label="Site Ayarları" hidden={!settingsExpanded}>
        {settingGroups.map(group => (
          <button key={group.id} type="button" aria-current={settingsGroup.id === group.id ? "page" : undefined}
            onClick={() => openSettingsGroup(group)}>{group.label}</button>
        ))}
      </div>
      {technicalTabs.length > 0 && <div className="newsroom-nav-section" role="group" aria-labelledby="technical-tools-label"><div className="newsroom-nav-section-label" id="technical-tools-label"><span>Teknik ve SEO</span><small>Yönlendirme ve altyapı</small></div><div className="newsroom-nav-submenu">{technicalTabs.map((item) => <button className={tab === item.id ? "active" : ""} onClick={() => changeTab(item.id)} type="button" key={item.id}><i>{item.icon}</i>{item.label}</button>)}</div></div>}</nav><div className="newsroom-ai"><span>AI HABER MASASI</span><strong>Editör kontrolü açık</strong><p>AI taslakları onay olmadan yayınlanamaz.</p></div><a className="back-site" href="/">← Siteye dön</a></aside>
    <section className="newsroom-main"><header className="newsroom-top"><div><span>KOZA TV / İÇERİK MERKEZİ</span><h1>{title}</h1><p>{tab === "adsense" ? "Sitenin reklam kodunu ve bağlı yayıncı hesabını yönetin." : tab === "system" ? "Disk, veritabanı, medya eşleşmesi ve yedek sağlığını tek ekrandan izleyin." : tab === "settings" ? settingsGroup.description : tab === "redirects" ? "Eski site adreslerini yeni adreslere eşleyerek arama motoru değerini koruyun." : tab === "ads" ? "Reklam konumlarını, kampanyaları, kreatifleri ve yayın tarihlerini yönetin." : tab === "homepage" ? "Manşet, manşet yanı ve manşet altı haberlerini sürükleyip sıralayın." : tab === "studio" ? "Görevlendirme, blok içerik, revizyon ve yayın onayını tek ekranda yönetin." : tab === "categories" ? "Menü yapısını, kategori sırasını ve SEO bilgilerini yönetin." : tab === "media" ? "Kalıcı fotoğraf ve videoları, açıklamaları ve kullanım alanlarını yönetin." : tab === "users" ? "Ekip hesaplarını ve yayın yetkilerini güvenle yönetin." : tab === "editor" ? "İçerik, fotoğraf, video, kaynak ve SEO alanlarını birlikte hazırlayın." : "Koza TV yayın operasyonu"}</p></div><div className="newsroom-account-tools"><div className="admin-accessibility" role="group" aria-label="Admin görünüm boyutu"><span>Görünüm</span><button type="button" aria-label="Admin görünümünü küçült" title="Yönetim panelini küçült" disabled={adminScaleIndex === 0} onClick={() => changeAdminScale(-1)}>A−</button><output aria-live="polite">{adminScale.percent}%</output><button type="button" aria-label="Admin görünümünü büyüt" title="Yönetim panelini büyüt" disabled={adminScaleIndex === adminScaleOptions.length - 1} onClick={() => changeAdminScale(1)}>A+</button></div><div className="newsroom-user"><b>{currentUser.fullName.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</b><span>{currentUser.fullName}<small>{roleLabels[currentUser.role]}</small></span><button type="button" onClick={logout}>Çıkış</button></div></div></header>
      {message && <div className={message.includes("alınamadı") || message.includes("edilemedi") || message.includes("yüklenemedi") ? "newsroom-message error" : "newsroom-message"}>{message}<button onClick={() => setMessage("")} aria-label="Mesajı kapat">×</button></div>}

      {tab === "studio" && <WorkflowStudio role={currentUser.role} userId={currentUser.id} sources={sources} onDirtyChange={setStudioDirty} />}

      {tab === "homepage" && currentUser.role === "admin" && <HomepageLayout onDirtyChange={setHomepageDirty} />}

      {tab === "system" && currentUser.role === "admin" && <SystemStatusPanel />}

      {tab === "settings" && <>
        <label className="settings-mobile">Site Ayarları
          <select value={settingsGroup.id} onChange={event => openSettingsGroup(settingGroups[event.target.selectedIndex])}>
            {settingGroups.map(group => <option key={group.id} value={group.id}>{group.label}</option>)}
          </select>
        </label>
        {settingsGroup.id === "kunye"
          ? <ImprintEditor canEdit={canManageOperations} onDirtyChange={setSettingsDirty} />
          : <SiteSettingsPanel key={settingsGroup.id} groupId={settingsGroup.id} canEdit={canManageOperations} onDirtyChange={setSettingsDirty} />}
      </>}

      {tab === "redirects" && <RedirectManager canEdit={canManageOperations} />}

      {tab === "adsense" && currentUser.role === "admin" && <AdSensePanel onDirtyChange={setAdDirty} />}

      {tab === "ads" && <AdvertisingCenter canEdit={canManageOperations} onDirtyChange={setAdDirty} />}

      {tab === "dashboard" && <><div className="newsroom-stats"><article><span>Yayındaki Haber</span><strong>{stats.published}</strong><small>Toplam {stats.total} kayıt</small></article><article><span>Editör Kuyruğu</span><strong>{stats.review}</strong><small>Onay bekleyen içerik</small></article><article><span>Aktif Kategori</span><strong>{categories.filter((item) => item.isVisible).length}</strong><small>Menüde görünür</small></article><article className="accent"><span>Medya Alanı</span><strong>{formatBytes(mediaStats.totalBytes)}</strong><small>{mediaStats.imageCount} fotoğraf · {mediaStats.videoCount} video</small></article></div><div className="newsroom-grid"><section className="newsroom-card desk-list"><div className="card-title"><div><span>EDİTÖR KUYRUĞU</span><h2>İnceleme bekleyenler</h2></div><button onClick={() => setTab("articles")}>Tüm haberler →</button></div>{reviewQueue.length ? reviewQueue.map((article) => <button className="queue-row" onClick={() => editArticle(article)} key={article.id}><img src={article.heroImage} alt="" /><span><b>{article.category}</b><strong>{article.title}</strong><small>{article.author && `${article.author} · `}{relativeDate(article.updatedAt)}</small></span><i>İncele →</i></button>) : <div className="empty-state">İnceleme kuyruğu temiz.</div>}</section><aside className="newsroom-card today-flow"><div className="card-title"><div><span>BUGÜN</span><h2>Yayın akışı</h2></div></div>{articles.slice(0, 6).map((article) => <div className="today-row" key={article.id}><time>{relativeDate(article.publishedAt ?? article.updatedAt).split(" ").slice(-1)}</time><span><b className={`status status-${article.status}`}>{statusLabels[article.status]}</b><p>{article.title}</p></span></div>)}</aside></div></>}

      {tab === "articles" && <section className="newsroom-card archive"><div className="archive-toolbar"><div>{(["all", "published", "review", "scheduled", "draft"] as const).map((value) => <button className={filter === value ? "active" : ""} onClick={() => { setFilter(value); setArchivePage(1); setArticleSearching(true); }} key={value}>{value === "all" ? "Tümü" : statusLabels[value]}</button>)}</div><label className="archive-search"><input type="search" value={articleQuery} onChange={(event) => { const value = event.target.value; setArticleQuery(value); setArchivePage(1); setArticleSearching(true); }} maxLength={120} placeholder="Başlık, yazar, kaynak veya sorumlu ara…" aria-label="Haber arşivinde ara" /><small role="status">{articleSearching ? "Aranıyor…" : archiveError ? "Arama tamamlanamadı" : `${archiveTotal} haber`}</small></label>{canEdit && <button className="primary" onClick={newArticle}>+ Yeni haber</button>}</div><div className="article-table" aria-busy={articleSearching}><div className="table-head"><span>Haber</span><span>Durum</span><span>Kaynak ve sorumlu</span><span>Güncelleme</span><span>İşlem</span></div>{!articleSearching && !archiveError && visibleArticles.map((article) => <div className="table-row" key={article.id}><span className="article-cell"><img src={article.heroImage} alt="" /><span><b>{article.category}{article.agencyUpdatePending ? " · Ajans güncellemesi bekliyor" : ""}</b><strong>{article.title}</strong></span></span><span className="table-status"><i className={`status status-${article.status}`}>{statusLabels[article.status]}</i></span><span className="table-source"><b>{article.sourceName || "Kaynak belirtilmedi"}</b><small>İlk ekleyen: {article.createdBy || "—"}</small><small>Son güncelleyen: {article.updatedBy || "—"}</small></span><span className="table-updated">{relativeDate(article.updatedAt)}</span><span className="table-actions">{article.status === "published" && <a className="published-article-link" href={`/haber/${article.slug}`} target="_blank" rel="noreferrer" aria-label={`${article.title} yayındaki haberine git`}>Habere git <span aria-hidden="true">↗</span></a>}{canOpenArticle(article) && <button type="button" onClick={() => editArticle(article)} aria-label={`${article.title} haberini düzenle`}>Düzenle <span aria-hidden="true">→</span></button>}{article.status !== "published" && !canOpenArticle(article) && <small>Salt okunur</small>}</span></div>)}{articleSearching && <p className="archive-empty" role="status">Haberler yükleniyor…</p>}{archiveError && <div className="archive-empty" role="alert">{archiveError} <button type="button" onClick={() => setArchiveRetry(value => value + 1)}>Yeniden dene</button></div>}{!articleSearching && !archiveError && articleResults && visibleArticles.length === 0 && <p className="archive-empty">{articleQuery.trim() ? `“${articleQuery.trim()}” için haber bulunamadı.` : "Bu durumda haber bulunmuyor."}</p>}</div><nav className="archive-pagination" aria-label="Haber arşivi sayfaları"><button type="button" disabled={articleSearching || archivePage <= 1} onClick={() => { setArchivePage(value => value - 1); setArticleSearching(true); }}>← Önceki</button><span>Sayfa {archivePage} / {archivePages} · {archiveTotal} haber</span><button type="button" disabled={articleSearching || archivePage >= archivePages} onClick={() => { setArchivePage(value => value + 1); setArticleSearching(true); }}>Sonraki →</button></nav></section>}

      {tab === "editor" && <div className="editor-layout"><section className="editor-form"><div className="editor-section"><div className="editor-section-head"><span>01</span><div><h2>Haber içeriği</h2><p>Başlık, spot ve haber metnini hazırlayın.</p></div></div><label className="editor-title-field">Haber başlığı <small>{form.title.length}/110</small><input value={form.title} maxLength={110} onChange={(event) => update("title", event.target.value)} placeholder="Okurun haberi tek bakışta anlayacağı güçlü başlık" />{errors.title && <em>{errors.title}</em>}</label><label className="editor-spot-field">Spot / kısa özet <small>{form.spot.length}/500</small><textarea value={form.spot} maxLength={500} rows={5} onChange={(event) => update("spot", event.target.value)} placeholder="Haberin en önemli bilgisini kısa ve anlaşılır biçimde özetleyin" />{errors.spot && <em>{errors.spot}</em>}</label><div className="body-editor-field"><div className="body-editor-label"><strong>Haber metni</strong><span>Kalın, italik, ara başlık, liste, bağlantı, tablo, görsel ve videoyu metnin istediğiniz yerine ekleyebilirsiniz.</span></div><RichEditor value={form.bodyHtml} disabled={!canEdit} onChange={setBodyHtml} />{errors.body && <em>{errors.body}</em>}</div></div>
        <div className="editor-section"><div className="editor-section-head"><span>02</span><div><h2>Medya ve kaynak</h2><p>Görsel, yazar ve isteğe bağlı kaynak bilgilerini düzenleyin.</p></div></div>
          <div className="media-editor-actions"><label className="upload-inline">↑ Bilgisayardan görsel yükle<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={saving} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadMedia(file, "image"); }} /></label><button type="button" onClick={() => openMediaPicker("image")}>▧ Kütüphanede ara</button><button type="button" className="breaking-image-button" onClick={() => { changeCover("/news/son-dakika-1280x720.png"); update("imageAlt", "Koza TV Son Dakika görseli"); setMessage("1280 × 720 Son Dakika görseli kapak olarak seçildi."); }}>● Hazır Son Dakika görselini kullan</button><label className="upload-inline video-upload">↑ Bilgisayardan video yükle<input type="file" accept="video/mp4,video/webm" disabled={saving} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadMedia(file, "video"); }} /></label><button type="button" onClick={() => openMediaPicker("video")}>▶ Kütüphanede video ara</button><small>Fotoğraf en fazla 12 MB · MP4/WebM video en fazla 150 MB</small></div>
          {mediaPickerKind && <div className="media-picker-panel"><div className="media-search"><label><span>{mediaPickerKind === "video" ? "Kütüphanede video ara" : "Arşivde fotoğraf ara"}</span><input type="search" value={mediaQuery} onChange={(event) => setMediaQuery(event.target.value)} placeholder="Dosya adı, açıklama veya ajans ara…" /></label>{mediaQuery && <button type="button" onClick={() => setMediaQuery("")} aria-label="Medya aramasını temizle">Temizle</button>}<small aria-live="polite">{mediaSearching ? "Aranıyor…" : mediaSearchError || `${visibleMedia.length} sonuç`}</small></div><div className="media-picker">{visibleMedia.map((item) => <button type="button" className={(mediaPickerKind === "video" ? form.videoUrl : form.heroImage) === item.publicUrl ? "selected" : ""} onClick={() => { if (mediaPickerKind === "video") { setForm((current) => ({ ...current, videoUrl: item.publicUrl })); setMessage("Haber videosu arşivden seçildi."); } else { setForm((current) => ({ ...current, ...coverChange(current, item.publicUrl), imageAlt: item.altText })); setErrors((current) => ({ ...current, heroImage: "", photoSource: "" })); setMessage("Kapak görseli arşivden seçildi."); } setMediaPickerKind(null); }} key={item.id}>{isVideo(item) ? <div className="media-video-thumb"><video src={item.publicUrl} muted preload="metadata" aria-label={item.altText || item.originalName} /><i aria-hidden="true">▶</i></div> : <img src={item.publicUrl} alt={item.altText} />}<span>{item.originalName}</span><small>{item.altText || item.credit || "Açıklama yok"}</small></button>)}{!mediaSearching && visibleMedia.length === 0 && <div className="media-search-empty"><strong>{mediaPickerKind === "video" ? "Video bulunamadı" : "Fotoğraf bulunamadı"}</strong><span>Özgür Özel, Meclis veya ajans adı gibi bir kelime deneyin; isterseniz bilgisayardan yükleyin.</span></div>}</div></div>}
          {form.videoUrl && <div className="selected-video"><span aria-hidden="true">▶</span><div><strong>Haber videosu hazır</strong><small>{form.videoUrl.split("/").pop()}</small></div><button type="button" onClick={() => update("videoUrl", "")}>Videoyu kaldır</button></div>}
          <p className="video-placement-note"><strong>Video yerleşimi:</strong> Video, haberde kapak fotoğrafının altında ve haber metninden önce gösterilir. Metin içindeki ek videolar Yayın Stüdyosu&apos;ndan istenen paragrafa yerleştirilebilir.</p>
          <div className="form-grid"><label>Kapak görseli yolu <small>Zorunlu</small><input aria-invalid={Boolean(errors.heroImage)} value={form.heroImage} onChange={(event) => changeCover(event.target.value)} />{errors.heroImage && <em>{errors.heroImage}</em>}</label><label>Görsel alternatif metni<input value={form.imageAlt} onChange={(event) => update("imageAlt", event.target.value)} placeholder="Görselde ne var?" /></label>
            <PhotoSourceField value={form.photoSource} onChange={value => update("photoSource", value)} disabled={!canEdit || saving} error={errors.photoSource} />
            <label>Haber kaynağı <small>İsteğe bağlı</small><input value={form.sourceName} onChange={(event) => update("sourceName", event.target.value)} /></label><label>Kaynak URL <small>İsteğe bağlı</small><input value={form.sourceUrl} onChange={(event) => update("sourceUrl", event.target.value)} placeholder="https://" />{errors.sourceUrl && <em>{errors.sourceUrl}</em>}</label><label>Video bağlantısı / kütüphane yolu <small>İsteğe bağlı</small><input value={form.videoUrl} onChange={(event) => update("videoUrl", event.target.value)} placeholder="Kütüphaneden seçin veya YouTube, Vimeo, HLS adresi girin" />{errors.videoUrl && <em>{errors.videoUrl}</em>}</label><label>Yazar / servis <small>İsteğe bağlı</small><input value={form.author} onChange={(event) => update("author", event.target.value)} /></label></div></div>
        <div className="editor-section agency-article-fields"><div className="editor-section-head"><span>03</span><div><h2>Ajans bilgileri</h2><p>Bu alanların tamamı isteğe bağlıdır; bağlantıyı kaldırırsanız ziyaretçi sayfasında ajans bildirimi gösterilmez.</p></div></div>{form.agencyUpdatePending ? <div className="agency-warning"><strong>Yeni ajans sürümü bekliyor</strong><p>Editör koruması açık olduğu için yeni veri mevcut metnin üzerine yazılmadı. Koruma seçimini kaldırıp kaydettikten sonra akışı yeniden çekerek ajans sürümünü uygulayabilirsiniz.</p></div> : null}<div className="form-grid"><label>Bağlı ajans <small>İsteğe bağlı</small><select disabled={!canManageAgencyMetadata} value={form.agencySourceId ?? ""} onChange={(event) => update("agencySourceId", event.target.value ? Number(event.target.value) : null)}><option value="">Ajans bağlantısı yok</option>{sources.filter((source) => source.type === "agency").map((source) => <option value={source.id} key={source.id}>{source.name}</option>)}</select></label><label>Ajans kayıt numarası <small>İsteğe bağlı</small><input disabled={!canManageAgencyMetadata} value={form.agencyExternalId} onChange={(event) => update("agencyExternalId", event.target.value)} /></label><label>Ajans telif bilgisi <small>İsteğe bağlı</small><input disabled={!canManageAgencyMetadata} value={form.agencyCredit} onChange={(event) => update("agencyCredit", event.target.value)} /></label><label className="studio-check"><input disabled={!canManageAgencyMetadata || !form.agencySourceId} type="checkbox" checked={Boolean(form.agencyEditorialLock)} onChange={(event) => update("agencyEditorialLock", event.target.checked ? 1 : 0)} /> Editör değişikliklerini otomatik ajans güncellemelerine karşı koru</label></div></div>
        <div className="editor-section"><div className="editor-section-head"><span>04</span><div><h2>Yayın ve SEO</h2><p>Kategori, ana sayfa konumu ve arama alanlarını kontrol edin.</p></div></div><div className="form-grid"><label>Kategori<select value={form.category} onChange={(event) => update("category", event.target.value)}>{categories.map((category) => <option value={category.name} key={category.id}>{category.name}{category.isVisible ? "" : " (gizli)"}</option>)}</select></label><label>Planlanan tarih<input disabled={!canPublish} type="datetime-local" value={typeof form.scheduledAt === "string" ? form.scheduledAt : ""} onChange={(event) => update("scheduledAt", event.target.value)} />{errors.scheduledAt && <em>{errors.scheduledAt}</em>}</label><label className="wide">Ana sayfa konumu<small>Seçim yapılmazsa haber Son Haberler bölümüne eklenir.</small><select value={form.homepagePlacement ?? "latest"} onChange={(event) => update("homepagePlacement", event.target.value as HomepagePlacement)}><option value="latest">Son Haberler (varsayılan)</option><option value="slider">Manşet · Slider</option><option value="side">Manşet-sol · Günün Akışı alanı</option><option value="below">Manşet altı</option></select>{errors.homepagePlacement && <em>{errors.homepagePlacement}</em>}</label><label className="wide">Manşet yazısı konumu<small>Yalnız slider seçildiğinde, fotoğraftaki ana kişiyi kapatmayan köşeyi belirler.</small><select disabled={form.homepagePlacement !== "slider"} value={form.headlinePosition ?? "left-bottom"} onChange={(event) => update("headlinePosition", event.target.value as HeadlinePosition)}><option value="left-top">Sol üst</option><option value="left-bottom">Sol alt</option><option value="right-top">Sağ üst</option><option value="right-bottom">Sağ alt</option></select>{errors.headlinePosition && <em>{errors.headlinePosition}</em>}</label><label className="wide">SEO başlığı<input value={form.seoTitle} onChange={(event) => update("seoTitle", event.target.value)} placeholder="Boş bırakılırsa haber başlığı kullanılır" /></label><label className="wide">SEO açıklaması<textarea rows={2} value={form.seoDescription} onChange={(event) => update("seoDescription", event.target.value)} placeholder="Boş bırakılırsa spot kullanılır" /></label></div><div className="editor-checks"><label title="Yalnız ana sayfadaki Foto Galeri vitrininde gösterir; Foto Galeri sayfasını etkilemez"><input type="checkbox" checked={Boolean(form.isHomepageGallery)} onChange={(event) => update("isHomepageGallery", event.target.checked ? 1 : 0)} /> Ana sayfada Foto Galeri’de göster</label><label title="Yayınlandıktan sonraki 4 saat boyunca kırmızı şerit ve son dakika akışında gösterir"><input type="checkbox" checked={Boolean(form.isBreaking)} onChange={(event) => update("isBreaking", event.target.checked ? 1 : 0)} /> Son dakika olarak öne çıkar (4 saat)</label></div></div></section>
        <aside className="editor-aside"><div className="preview-card"><div className="preview-label">CANLI ÖNİZLEME</div>{form.heroImage ? <figure><img src={form.heroImage} alt="" /><PhotoCredit source={form.photoSource} /></figure> : <div className="preview-image-missing"><b>Kapak fotoğrafı seçilmedi</b><span>Kaydetmek için önce bir fotoğraf seçin.</span></div>}<span>{form.category}</span><h2>{form.title || "Haber başlığınız burada görünecek"}</h2><p>{form.spot || "Haber spotu kartlarda ve paylaşım alanlarında bu şekilde görünecek."}</p>{form.author.trim() && <small>{form.author}</small>}</div><div className="publish-card"><h3>Yayın kontrolü</h3><ul><li className={form.title.length >= 12 ? "ok" : ""}>Başlık hazır</li><li className={form.spot.length >= 24 && form.spot.length <= 500 ? "ok" : ""}>Spot hazır</li><li className={form.body.length >= 1 ? "ok" : ""}>Haber metni hazır</li><li className={form.heroImage ? "ok" : ""}>Kapak fotoğrafı</li><li className={form.imageAlt ? "ok" : ""}>Görsel açıklaması</li></ul>{canPublish ? <button disabled={saving} onClick={() => saveArticle("published")} className="publish">Şimdi yayınla</button> : null}<button disabled={saving} onClick={() => saveArticle("review")}>Editör incelemesine gönder</button>{canPublish ? <button disabled={saving} onClick={() => saveArticle("scheduled")}>Yayını planla</button> : null}<button disabled={saving} onClick={() => saveArticle("draft")}>Taslak kaydet</button>{form.id && form.status === "published" && <a href={`/haber/${form.slug}`} target="_blank" rel="noreferrer">Yayındaki haberi gör →</a>}</div></aside></div>}

      {tab === "categories" && <div className="category-manager"><section className="newsroom-card"><div className="card-title"><div><span>MENÜ MİMARİSİ</span><h2>Tüm kategoriler</h2><p>Sıra numarası küçük olan kategoriler menüde önce görünür.</p></div><button onClick={() => setCategoryForm(emptyCategory)}>+ Yeni kategori</button></div><div className="category-admin-list"><div className="category-admin-head"><span /><span>Kategori</span><span>Haber</span><span>Sıra</span><span>Durum</span><span /></div>{categories.map((category) => <button type="button" onClick={() => setCategoryForm(category)} key={category.id}><i style={{ background: category.color }} /><span><strong>{category.name}</strong><small>/kategori/{category.slug}</small></span><b>{category.articleCount}</b><b>{category.navOrder}</b><em className={category.isVisible ? "visible" : ""}>{category.isVisible ? "Menüde" : "Gizli"}</em><span>→</span></button>)}</div></section><aside className="newsroom-card category-form"><span>{categoryForm.id ? "KATEGORİYİ DÜZENLE" : "YENİ KATEGORİ"}</span><h2>{categoryForm.id ? categoryForm.name : "Kategori oluştur"}</h2><form onSubmit={saveCategory}><label>Kategori adı<input value={categoryForm.name} onChange={(event) => setCategoryForm({ ...categoryForm, name: event.target.value })} placeholder="Örn. Sağlık" /></label><label>URL kısa adı<input value={categoryForm.slug} onChange={(event) => setCategoryForm({ ...categoryForm, slug: event.target.value })} placeholder="Otomatik oluşturulur" /></label><label>Açıklama<textarea rows={3} value={categoryForm.description} onChange={(event) => setCategoryForm({ ...categoryForm, description: event.target.value })} /></label><div className="category-form-pair"><label>Menü sırası<input type="number" value={categoryForm.navOrder} onChange={(event) => setCategoryForm({ ...categoryForm, navOrder: Number(event.target.value) })} /></label><label>Vurgu rengi<input type="color" value={categoryForm.color} onChange={(event) => setCategoryForm({ ...categoryForm, color: event.target.value })} /></label></div><label>SEO başlığı<input value={categoryForm.seoTitle} onChange={(event) => setCategoryForm({ ...categoryForm, seoTitle: event.target.value })} /></label><label>SEO açıklaması<textarea rows={2} value={categoryForm.seoDescription} onChange={(event) => setCategoryForm({ ...categoryForm, seoDescription: event.target.value })} /></label><div className="category-visibility"><input aria-label="Menüde göster" type="checkbox" checked={Boolean(categoryForm.isVisible)} onChange={(event) => setCategoryForm({ ...categoryForm, isVisible: event.target.checked ? 1 : 0 })} /><span><strong>Menüde göster</strong><small>Kapatılırsa kategori URL&apos;si ve menü bağlantısı gizlenir.</small></span></div><button type="submit" disabled={saving}>{saving ? "Kaydediliyor…" : "Kategoriyi kaydet"}</button></form></aside></div>}

      {tab === "media" && <div className="media-manager"><section className="media-toolbar"><div><span>KALICI DEPOLAMA</span><strong>{formatBytes(mediaStats.totalBytes)} / {formatBytes(mediaStats.quotaBytes)}</strong><small>{mediaStats.imageCount} fotoğraf · {mediaStats.videoCount} video · diskte en az 1 GB boş alan korunur</small></div><label>Medya açıklaması<input value={uploadMeta.altText} onChange={(event) => setUploadMeta({ ...uploadMeta, altText: event.target.value })} placeholder="Örn. Özgür Özel Meclis konuşması" /></label><label>Fotoğraf / video kredisi<input value={uploadMeta.credit} onChange={(event) => setUploadMeta({ ...uploadMeta, credit: event.target.value })} placeholder="Koza TV / AA / DHA…" /></label><div className="media-upload-group"><label className="media-upload-button">↑ Fotoğraf yükle<input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={saving} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadMedia(file); }} /></label><label className="media-upload-button video-upload">↑ Video yükle<input type="file" accept="video/mp4,video/webm" disabled={saving} onChange={(event) => { const file = event.target.files?.[0]; if (file) void uploadMedia(file); }} /></label></div></section><section className="media-library-search"><div className="media-kind-tabs" role="group" aria-label="Medya türü">{(["all", "image", "video"] as MediaKind[]).map((kind) => <button type="button" className={mediaLibraryKind === kind ? "active" : ""} onClick={() => setMediaLibraryKind(kind)} key={kind}>{kind === "all" ? "Tümü" : kind === "image" ? `Fotoğraflar (${mediaStats.imageCount})` : `Videolar (${mediaStats.videoCount})`}</button>)}</div><label><span>Arşivde medya ara</span><input type="search" value={mediaQuery} onChange={(event) => setMediaQuery(event.target.value)} placeholder="Dosya adı, açıklama veya ajans ara…" /></label>{mediaQuery && <button type="button" onClick={() => setMediaQuery("")}>Aramayı temizle</button>}<small aria-live="polite">{mediaSearching ? "Aranıyor…" : mediaSearchError || `${visibleMedia.length} sonuç gösteriliyor`}</small></section><section className="media-library-grid">{visibleMedia.length ? visibleMedia.map((item) => <article className={isVideo(item) ? "video-asset" : ""} key={item.id}><div>{isVideo(item) ? <div className="media-video-thumb"><video src={item.publicUrl} muted preload="metadata" aria-label={item.altText || item.originalName} /><i aria-hidden="true">▶</i></div> : <img src={item.publicUrl} alt={item.altText} />}<button type="button" onClick={() => { if (isVideo(item)) { setForm((current) => ({ ...current, videoUrl: item.publicUrl })); setMessage("Haber videosu arşivden seçildi."); } else { setForm((current) => ({ ...current, ...coverChange(current, item.publicUrl), imageAlt: item.altText })); setMessage("Kapak görseli arşivden seçildi."); } setMediaPickerKind(null); setTab("editor"); }}>Haberde kullan</button></div><strong>{item.originalName}</strong><p>{item.altText || "Açıklama girilmemiş"}</p><small>{isVideo(item) ? "VİDEO · " : "FOTOĞRAF · "}{formatBytes(item.sizeBytes)} · {item.credit || "Kredi belirtilmemiş"}</small></article>) : <div className="media-empty"><span>{mediaLibraryKind === "video" ? "▶" : "▧"}</span><h2>{mediaQuery ? "Medya bulunamadı" : mediaLibraryKind === "video" ? "Video kütüphanesi boş" : "Medya kütüphanesi boş"}</h2><p>{mediaQuery ? "Özgür Özel, Meclis veya ajans adı gibi başka bir kelime deneyin." : "Fotoğraf veya MP4/WebM video yüklediğinizde kalıcı medya alanına kaydedilecek."}</p></div>}</section></div>}

      {tab === "sources" && <AgencySources categories={categories} onChanged={refresh} />}

      {tab === "users" && currentUser.role === "admin" && <div className="users-layout"><section className="newsroom-card"><div className="card-title"><div><span>EKİP ERİŞİMİ</span><h2>Yetkili kullanıcılar</h2><p>Her hesap yalnızca rolüne tanımlı işlemleri yapabilir.</p></div></div><div className="user-list"><div className="user-list-head"><span>Kullanıcı</span><span>Rol</span><span>Son giriş</span><span>Durum</span></div>{users.map((user) => <article key={user.id}><div className="user-identity"><b>{user.fullName.split(" ").map((part) => part[0]).join("").slice(0, 2).toUpperCase()}</b><span><strong>{user.fullName}</strong><small>{user.email}</small></span></div>{user.id === currentUser.id ? <em>{roleLabels[user.role]} (siz)</em> : <label className="user-role-select"><span className="visually-hidden">{user.fullName} rolü</span><select value={user.role} disabled={saving} onChange={(event) => void updateUser(user.id, { role: event.target.value as Role })}>{(Object.keys(roleLabels) as Role[]).map((role) => <option value={role} key={role}>{roleLabels[role]}</option>)}</select></label>}<time>{user.lastLoginAt ? relativeDate(user.lastLoginAt) : "Henüz giriş yapmadı"}</time><div className="user-state"><i className={user.active ? "active" : ""}>{user.mustChangePassword ? "Parola bekliyor" : user.active ? "Aktif" : "Kapalı"}</i>{user.id !== currentUser.id && <button type="button" disabled={saving} onClick={() => void updateUser(user.id, { active: !user.active })}>{user.active ? "Pasife al" : "Aktif et"}</button>}</div></article>)}</div></section><aside className="newsroom-card user-add"><span>YENİ KULLANICI</span><h2>Ekip hesabı aç</h2><p>Geçici parolayı güvenli biçimde kullanıcıya iletin. İlk girişte değiştirmesi zorunludur.</p><form onSubmit={addUser}><label>Ad soyad<input value={userForm.fullName} onChange={(event) => setUserForm({ ...userForm, fullName: event.target.value })} required /></label><label>E-posta<input type="email" value={userForm.email} onChange={(event) => setUserForm({ ...userForm, email: event.target.value })} required /></label><label>Rol<select value={userForm.role} onChange={(event) => setUserForm({ ...userForm, role: event.target.value as Role })}><option value="admin">Yönetici</option><option value="publisher">Yayın Yönetmeni</option><option value="editor">Editör</option><option value="reporter">Muhabir</option><option value="viewer">Görüntüleyici</option></select></label><label>Geçici parola<input type="password" autoComplete="new-password" minLength={12} value={userForm.password} onChange={(event) => setUserForm({ ...userForm, password: event.target.value })} placeholder="12+ karakter, Aa, 1, !" required /></label><button disabled={saving} type="submit">{saving ? "Oluşturuluyor…" : "Kullanıcı oluştur"}</button></form><div className="role-note"><b>Yönetici</b> tüm sistemi; <b>Yayın Yönetmeni</b> yayın ve yapılandırmayı; <b>Editör/Muhabir</b> taslakları; <b>Görüntüleyici</b> yalnızca okumayı yönetir.</div></aside></div>}
    </section>
  </main>;
}
