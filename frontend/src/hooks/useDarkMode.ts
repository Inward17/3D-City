import { useState, useEffect } from 'react';

const KEY = 'darkMode';

/** What the user chose, or null while they have not. Storage may be blocked or damaged. */
function chosen(): boolean | null {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === 'true' ? true : stored === 'false' ? false : null;
  } catch {
    return null;
  }
}

export function useDarkMode() {
  const [isDark, setIsDark] = useState(() => chosen() ?? window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  // Follow the system until the user chooses.
  useEffect(() => {
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      if (chosen() === null) setIsDark(e.matches);
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  const toggleDarkMode = () => {
    try { localStorage.setItem(KEY, String(!isDark)); } catch { /* lasts until the page closes */ }
    setIsDark(!isDark);
  };

  return { isDark, toggleDarkMode };
}
