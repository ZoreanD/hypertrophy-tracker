'use client';

import { useEffect } from 'react';

function syncThemeFromStorage() {
  try {
    const theme = localStorage.getItem('theme');
    if (theme) document.documentElement.dataset.theme = theme;
    else delete document.documentElement.dataset.theme;

    if (localStorage.getItem('navIcons') === '1') {
      document.documentElement.dataset.navIcons = '1';
    } else {
      delete document.documentElement.dataset.navIcons;
    }
  } catch {
    // Storage unavailable
  }
}

export default function ThemeSync() {
  useEffect(() => {
    syncThemeFromStorage();
    const onPageShow = () => syncThemeFromStorage();
    const onPopState = () => syncThemeFromStorage();
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === 'theme' || e.key === 'navIcons') {
        syncThemeFromStorage();
      }
    };
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('popstate', onPopState);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return null;
}
