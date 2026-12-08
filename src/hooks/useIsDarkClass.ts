import { useEffect, useState } from 'react';

/**
 * Tracks the `dark` class on <html>. useDarkMode() keeps its state locally per
 * call site, so calling it here would spin up a second, independent copy that
 * fights the toggle over localStorage — observing the class is the honest read.
 */
export function useIsDarkClass(): boolean {
  const [isDark, setIsDark] = useState(
    () => document.documentElement.classList.contains('dark')
  );

  useEffect(() => {
    const el = document.documentElement;
    const observer = new MutationObserver(() =>
      setIsDark(el.classList.contains('dark'))
    );
    observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}
