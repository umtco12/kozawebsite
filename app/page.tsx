import type { Metadata } from "next";
import { getSiteSettings, listHomepageArticles, listBreakingArticles, listLatestArticles } from "../db";
import { displaySpot, displayTitle } from "../db/title-model.mjs";
import { LeadSlider } from "./site-client";
import { SiteFooter, SiteHeader, navCategories } from "./site-chrome";
import { AdSlot } from "./ad-slot";
import { HomeVideos } from "./home-videos";
import { HomeBreakingNews } from "./home-breaking-news";
import { BreakingTicker } from "./breaking-ticker";
import { ResponsiveImage } from "./responsive-image";
import { isActiveBreaking, toBreakingItems } from "../db/breaking-feed-model.mjs";
import { socialLinks } from "./site-config";
import "./home-breaking-news.css";

export const dynamic = "force-dynamic";

const homeTitle = "Koza TV | Son Dakika Haberleri ve Canlı Yayın";
const homeDescription = "Türkiye ve dünyadan son dakika haberleri, güncel gelişmeler, ekonomi, siyaset, spor ve canlı yayın; güvenilir haber ve güçlü yorum Koza TV’de.";

export const metadata: Metadata = {
  title: { absolute: homeTitle },
  description: null,
  openGraph: {
    title: homeTitle,
    description: homeDescription,
    url: "/",
    images: [{ url: "/og-v2.png", width: 1200, height: 630, alt: "Koza TV" }],
    locale: "tr_TR",
    siteName: "Koza TV",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: homeTitle,
    description: homeDescription,
    images: ["/og-v2.png"],
  },
};

export default async function Home() {
  const categories = navCategories();
  const settings = getSiteSettings();
  const sameAs = socialLinks(settings).map((item) => item.href).filter(Boolean);
  const organizationId = "https://www.kozatv.com.tr/#organization";

  /* Haber yalnız editörün yayın sırasında seçtiği ana sayfa bölgesine gider.
     Konum seçilmeyen kayıtlar slidera taşınmaz; Son Haberler havuzunda kalır. */
  const leadPool = listHomepageArticles("slider", 5);
  const sideNews = listHomepageArticles("side", 2);
  const belowNews = listHomepageArticles("below", 4);
  /* İlk kart haber akışı kutusuyla yan yana durur; ardından 12 kart dörderli üç sıra oluşturur. */
  const grid = listHomepageArticles("latest", 13);
  const leads = leadPool.map((article) => ({
    category: article.category,
    title: displayTitle(article.title),
    image: article.heroImage,
    imageAlt: article.imageAlt,
    href: `/haber/${article.slug}`,
    isBreaking: isActiveBreaking(article),
    headlinePosition: article.headlinePosition,
  }));

  /* Üstteki kırmızı şerit yalnız son dakika işaretli son beş haberi döndürür. */
  const breakingPool = listBreakingArticles(5, true);
  /* Yan kutu ise işaretten bağımsız olarak en son eklenen beş haberi gösterir:
     yeni haber en üste girer, beşinciyi listeden düşürür. */
  const feedPool = listLatestArticles(5);
  const gundemHref = categories.find((category) => category.slug === "gundem") ? "/kategori/gundem" : "/son-dakika";

  return (
    <main className="home">
      {/* vinext beta kök canonical değerini atlıyor ve sayfa açıklamasını akışın sonunda
          üretiyor. React bu iki etiketi doğrudan belge başlığına taşır. */}
      <link rel="canonical" href="https://www.kozatv.com.tr/" />
      <meta name="description" content={homeDescription} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@type": "WebSite", name: "Koza TV", alternateName: "Koza TV Haber", url: "https://www.kozatv.com.tr/", inLanguage: "tr-TR", publisher: { "@id": organizationId }, potentialAction: { "@type": "SearchAction", target: { "@type": "EntryPoint", urlTemplate: "https://www.kozatv.com.tr/arama?q={search_term_string}" }, "query-input": "required name=search_term_string" } }).replace(/</g, "\\u003c") }} />
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ "@context": "https://schema.org", "@type": "NewsMediaOrganization", "@id": organizationId, name: "Koza TV", alternateName: "Koza TV Haber", url: "https://www.kozatv.com.tr/", logo: { "@type": "ImageObject", url: "https://www.kozatv.com.tr/koza-favicon-512.png", width: 512, height: 512 }, publishingPrinciples: "https://www.kozatv.com.tr/kurumsal/yayin-ilkeleri", sameAs }).replace(/</g, "\\u003c") }} />
      <SiteHeader categories={categories} active="home" />
      <div id="haber-bildirim-daveti" tabIndex={-1} />

      <BreakingTicker initialItems={toBreakingItems(breakingPool)} />

      <div className="wrap content">
        <header className="front-page-head">
          <div>
            <span>KOZA TV HABER</span>
            <strong>Günün Öne Çıkanları</strong>
          </div>
          <p>Türkiye ve dünyadan doğrulanmış gelişmeler, canlı akış ve güçlü yorum.</p>
        </header>

        <section className={`hero-grid${sideNews.length ? "" : " hero-grid-no-side"}`} aria-label="Öne çıkan haberler">
          <div className="hero-main">
            <LeadSlider items={leads} />
          </div>
          {sideNews.length > 0 && (
            <aside className="hero-side-news" aria-label="Manşet yanı haberleri">
              {sideNews.map((article, index) => (
                <a href={`/haber/${article.slug}`} className={`hero-side-card hero-side-card-${index + 1}`} key={article.id}>
                  <ResponsiveImage src={article.heroImage} alt={article.imageAlt} sizes="(max-width: 760px) calc(100vw - 24px), (max-width: 1100px) 50vw, 330px" preferredWidth={480} loading={index === 0 ? "eager" : "lazy"} />
                  <div>
                    <h2>{displayTitle(article.title)}</h2>
                  </div>
                </a>
              ))}
            </aside>
          )}
        </section>

        {belowNews.length > 0 && (
          <section className="headline-below" aria-label="Manşet altı haberleri">
            {belowNews.map((article) => (
              <a href={`/haber/${article.slug}`} className="headline-below-card" key={article.id}>
                <div className="headline-below-image">
                  <ResponsiveImage src={article.heroImage} alt={article.imageAlt} sizes="(max-width: 760px) calc(100vw - 24px), (max-width: 1100px) 50vw, 300px" preferredWidth={480} loading="lazy" />
                  {isActiveBreaking(article) ? <b className="breaking-ribbon">SON DAKİKA</b> : null}
                </div>
                <div><span>{article.category}</span><h2>{displayTitle(article.title)}</h2></div>
              </a>
            ))}
          </section>
        )}

        <AdSlot placement="home_billboard" className="ad-home-billboard" />

        <section className="main-columns latest-news-section" id="gundem">
          <div>
            <div className="section-head"><div><span>GÜNCEL</span><h2>Son Haberler</h2></div><a href={gundemHref}>Tümünü Gör →</a></div>
            <div className={`latest-lead-layout latest-with-breaking${grid[0] ? "" : " latest-no-lead"}`}>
              {grid[0] ? (
                <a href={`/haber/${grid[0].slug}`} className="news-card featured" key={grid[0].id}>
                  <div className="news-thumb"><ResponsiveImage src={grid[0].heroImage} alt={grid[0].imageAlt} sizes="(max-width: 760px) 120px, (max-width: 1100px) 50vw, 560px" preferredWidth={768} loading="lazy" />{isActiveBreaking(grid[0]) ? <b className="breaking-ribbon">SON DAKİKA</b> : null}</div>
                  <div className="card-body">
                    <span>{grid[0].category}</span>
                    <h3>{displayTitle(grid[0].title)}</h3>
                    <p>{displaySpot(grid[0].spot, grid[0].title)}</p>
                  </div>
                </a>
              ) : null}
              <HomeBreakingNews initialItems={toBreakingItems(feedPool)} />
            </div>
            <div className="news-grid latest-news-grid">
              {grid.slice(1).map((article) => (
                <a href={`/haber/${article.slug}`} className="news-card" key={article.id}>
                  <div className="news-thumb"><ResponsiveImage src={article.heroImage} alt={article.imageAlt} sizes="(max-width: 760px) 120px, (max-width: 1100px) 50vw, 280px" preferredWidth={480} loading="lazy" />{isActiveBreaking(article) ? <b className="breaking-ribbon">SON DAKİKA</b> : null}</div>
                  <div className="card-body">
                    <span>{article.category}</span>
                    <h3>{displayTitle(article.title)}</h3>
                    <p>{displaySpot(article.spot, article.title)}</p>
                  </div>
                </a>
              ))}
            </div>
          </div>
        </section>

      </div>

      <HomeVideos />

      <SiteFooter categories={categories} />
    </main>
  );
}
