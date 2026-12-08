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

// A neutral surface and restrained blue. The original layout and system type stay the same.
const jiarenBlue: BrandVariants = {
  10: '#0f172a', 20: '#172345', 30: '#1c2e56', 40: '#213b72', 50: '#284682', 60: '#2d5198', 70: '#335ca6',
  80: '#3763b0', 90: '#4b76c4', 100: '#6288d0', 110: '#7b9cda', 120: '#96afe2', 130: '#aebfec', 140: '#c5d4f3',
  150: '#dae4f8', 160: '#eff3fc',
};
export const jiarenLightTheme: Theme = {
  ...createLightTheme(jiarenBlue), ...macOverrides,
  colorNeutralBackground1: '#ffffff', colorNeutralBackground2: '#f4f6fa',
  colorNeutralForeground1: '#1b2230', colorNeutralStroke2: '#d8e0ec',
  colorBrandBackground: '#335ca6', colorBrandStroke1: '#335ca6',
};
export const jiarenDarkTheme: Theme = {
  ...createDarkTheme(jiarenBlue), ...macOverrides,
  colorNeutralBackground1: '#1d232d', colorNeutralBackground2: '#262e3b',
  colorNeutralForeground1: '#eaf0fa', colorNeutralStroke2: '#425066',
  colorBrandBackground: '#3763b0', colorBrandStroke1: '#9bbbee',
};
