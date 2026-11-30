import { useState, useEffect } from 'react';
import { AppConfig } from '../types';

export function useAppConfig() {
  const [config, setConfig] = useState<AppConfig>({
    appName: 'WebTV',
    logoUrl: null,
    faviconUrl: null,
  });

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const res = await fetch('/api/config');
        if (!res.ok) return;
        const data: AppConfig = await res.json();
        if (!active) return;

        setConfig(data);

        if (data.appName) {
          document.title = data.appName;
        }

        if (data.faviconUrl) {
          const existing = document.querySelector("link[rel*='icon']") as HTMLLinkElement | null;
          if (existing) {
            existing.href = data.faviconUrl;
          } else {
            const link = document.createElement('link');
            link.rel = 'icon';
            link.href = data.faviconUrl;
            document.head.appendChild(link);
          }
        }
      } catch (err) {
        console.error('Erro ao carregar configurações:', err);
      }
    };

    load();
    return () => {
      active = false;
    };
  }, []);

  return config;
}
