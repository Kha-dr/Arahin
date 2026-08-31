import { writable } from 'svelte/store';

export type AppTheme = 'dark' | 'light';

function getInitialTheme(): AppTheme {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('arahin_theme');
    if (saved === 'dark' || saved === 'light') {
      return saved;
    }
    if (window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches) {
      return 'light';
    }
  }
  return 'dark';
}

export const appTheme = writable<AppTheme>(getInitialTheme());

appTheme.subscribe((theme) => {
  if (typeof window !== 'undefined') {
    localStorage.setItem('arahin_theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    if (theme === 'light') {
      document.body.classList.add('theme-light');
      document.body.classList.remove('theme-dark');
    } else {
      document.body.classList.add('theme-dark');
      document.body.classList.remove('theme-light');
    }
  }
});

export function toggleTheme() {
  appTheme.update((current) => (current === 'dark' ? 'light' : 'dark'));
}
