export function activeArticleAt(articles, viewportBottom) {
  if (!articles.length) return null;
  let active = articles[0];
  for (const article of articles) {
    if (article.top >= viewportBottom) break;
    active = article;
  }
  return active;
}

export function syncArticleLocation(articles, browser) {
  const { location, history, document, visualViewport } = browser;
  const viewportBottom = visualViewport ? visualViewport.offsetTop + visualViewport.height : browser.innerHeight;
  const active = activeArticleAt(articles, viewportBottom);
  if (!active || !/^\/haber\/[a-z0-9-]+$/.test(active.path) || !active.title?.trim()) return false;
  if (location.pathname === active.path) return false;
  history.replaceState(history.state, "", active.path);
  document.title = `${active.title} | Koza TV`;
  return true;
}
