import { useEffect, useRef } from 'react';
import { useThemeStore } from '@/store/themeStore';
import { useSettingsStore } from '@/store/settingsStore';
import { themes, applyCustomTheme, Palette } from '@/styles/themes';
import { useEnv } from '@/context/EnvContext';
import { setSystemUIVisibility } from '@/utils/bridge';

type UseThemeProps = {
  systemUIVisible?: boolean;
  appThemeColor?: keyof Palette;
};

export const useTheme = ({ appThemeColor = 'base-100', systemUIVisible }: UseThemeProps = {}) => {
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const isEink = settings?.globalViewSettings?.isEink;
  const isColorEink = settings?.globalViewSettings?.isColorEink;
  const isBwEink = isEink && !isColorEink;
  const highlightOpacity = settings?.globalViewSettings?.highlightOpacity ?? 0.4;
  const { themeColor, isDarkMode, updateAppTheme } = useThemeStore();

  const useFallbackColors = useRef(false);

  useEffect(() => {
    if (!appService?.hasSafeAreaInset || systemUIVisible === undefined) return;
    let active = true;
    void setSystemUIVisibility({ visible: systemUIVisible, darkMode: isDarkMode })
      .then((result) => {
        if (!active || result.error) return;
        const theme = useThemeStore.getState();
        if (systemUIVisible) theme.showSystemUI();
        else theme.dismissSystemUI();
        window.dispatchEvent(new Event('system-ui-changed'));
      })
      .catch((error) => console.warn('Could not update system bars', error));
    return () => {
      active = false;
    };
  }, [appService, systemUIVisible, isDarkMode]);

  useEffect(() => {
    updateAppTheme(appThemeColor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appThemeColor]);

  useEffect(() => {
    if (!themeColor || !themes.find((t) => t.name === themeColor)) return;
    if (useFallbackColors.current) {
      applyCustomTheme(undefined, themeColor, true);
    }
  }, [themeColor]);

  useEffect(() => {
    const customThemes = settings.globalReadSettings?.customThemes ?? [];
    customThemes.forEach((customTheme) => {
      applyCustomTheme(customTheme, undefined, useFallbackColors.current);
    });
    localStorage.setItem('customThemes', JSON.stringify(customThemes));
  }, [settings.globalReadSettings?.customThemes]);

  useEffect(() => {
    const colorScheme = isDarkMode ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', `${themeColor}-${colorScheme}`);
    document.documentElement.style.setProperty('color-scheme', colorScheme);
    document.documentElement.style.setProperty('--scroll-bg-opacity', isBwEink ? '1.0' : '0.5');
    document.documentElement.style.setProperty(
      '--overlayer-highlight-opacity',
      isBwEink ? '1.0' : String(highlightOpacity),
    );
    document.documentElement.style.setProperty(
      '--overlayer-highlight-blend-mode',
      isBwEink ? 'difference' : isDarkMode ? 'screen' : 'multiply',
    );
    // 搜索匹配遮罩颜色：主题自适应。浅色琥珀黄（multiply 混合在浅底变暗）、
    // 深色浅琥珀（screen 混合在深底提亮），由 foliate Overlayer.highlight 的
    // var(--search-highlight-color) 引用；透明度随 --overlayer-highlight-opacity。
    document.documentElement.style.setProperty(
      '--search-highlight-color',
      isDarkMode ? '#f59e0b' : '#fbbf24',
    );
    // 预览遮罩背景（完整 rgba，含 alpha）——不依赖 color-mix 的插值/兼容性，
    // 由搜索预览的 MatchHighlight 直接引用，保证与正文遮罩同色。
    document.documentElement.style.setProperty(
      '--search-highlight-bg',
      isDarkMode ? 'rgba(245, 158, 11, 0.45)' : 'rgba(251, 191, 36, 0.45)',
    );
    document.documentElement.style.setProperty(
      '--bg-texture-blend-mode',
      isDarkMode ? 'lighten' : 'multiply',
    );
  }, [themeColor, isDarkMode, isBwEink, highlightOpacity]);
};
