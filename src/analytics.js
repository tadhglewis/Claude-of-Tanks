const mountAnalytics = () => import('@vercel/analytics').then(({ inject }) => inject({
  mode: import.meta.env.PROD ? 'production' : 'development',
}));

// The analytics script only exists on the author's own Vercel site. Elsewhere it is a 404.
if (/(^|\.)(vercel\.app|kevinliu\.studio)$/.test(location.hostname)) window.setTimeout(() => {
  if ('requestIdleCallback' in window) requestIdleCallback(mountAnalytics, { timeout: 4000 });
  else mountAnalytics();
}, 3800);
