import { createDarkTheme, createLightTheme, type BrandVariants, type Theme } from '@fluentui/react-components';

/** A Fluent brand ramp around the macOS system blue (#007AFF at 80, Fluent's light-theme brand background). */
const macBlue: BrandVariants = {
  10: '#00122b', 20: '#001d45', 30: '#002960', 40: '#00357a', 50: '#004295', 60: '#004faf', 70: '#006ae6',
  80: '#007aff', 90: '#2b8cff', 100: '#4f9eff', 110: '#6eb0ff', 120: '#8cc1ff', 130: '#a9d2ff', 140: '#c6e2ff',
  150: '#e2f0ff', 160: '#f2f8ff',
};

const macFont = '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif';

const macOverrides: Partial<Theme> = {
  fontFamilyBase: macFont,
  borderRadiusSmall: '4px',
  borderRadiusMedium: '6px',
  borderRadiusLarge: '10px',
};

export const macLightTheme: Theme = { ...createLightTheme(macBlue), ...macOverrides };
// macOS dark mode uses a lighter blue (#0A84FF) for controls.
export const macDarkTheme: Theme = { ...createDarkTheme(macBlue), ...macOverrides, colorBrandBackground: '#0a84ff' };

// A muted ink palette, distinct from the classic system-blue look.
const inkGreen: BrandVariants = {
  10: '#101b17', 20: '#172822', 30: '#203a30', 40: '#2b4a3b', 50: '#355945', 60: '#3c654f', 70: '#477157',
  80: '#4c785d', 90: '#5a896a', 100: '#719b7d', 110: '#89ac91', 120: '#a1bea6', 130: '#b9d0ba', 140: '#d1e2d0',
  150: '#e5eee3', 160: '#f2f7ef',
};
export const jiarenLightTheme: Theme = {
  ...createLightTheme(inkGreen), ...macOverrides,
  colorNeutralBackground1: '#fffdf8', colorNeutralBackground2: '#f6f3eb',
  colorNeutralForeground1: '#23332a', colorNeutralStroke2: '#d8ddd0',
  colorBrandBackground: '#3c654f', colorBrandStroke1: '#3c654f',
};
export const jiarenDarkTheme: Theme = {
  ...createDarkTheme(inkGreen), ...macOverrides,
  colorNeutralBackground1: '#202923', colorNeutralBackground2: '#28332b',
  colorNeutralForeground1: '#edf2e7', colorNeutralStroke2: '#48574b',
  colorBrandBackground: '#477157', colorBrandStroke1: '#a1bea6',
};
