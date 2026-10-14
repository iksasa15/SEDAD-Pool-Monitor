export const sedad = {
  paper: '#f6f7f4',
  white: '#ffffff',
  ink: '#263c43',
  muted: '#718184',
  line: '#e0e7e5',
  blue: '#3d6473',
  navy: '#152f46',
  navyLine: '#354d61',
  navyText: '#c7d7e2',
  wash: '#eaf0f1',
  safe: '#36725b',
  safeBg: '#edf4ef',
  warning: '#986921',
  warningBg: '#faf2e3',
  danger: '#821f37',
  dangerSoft: '#a94b5e',
  dangerBg: '#f8eaed',
  water: '#abcbd0',
  tile: '#dce8e7',
  skin: '#bf967e',
  googleBlue: '#4285f4',
  googleGreen: '#34a853',
  googleYellow: '#fbbc05',
  googleRed: '#ea4335',
};

export const spacing = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  7: 32,
  8: 40,
};

export const radius = {
  card: 20,
  control: 12,
};

const colors = {
  light: {
    text: sedad.ink,
    tint: sedad.blue,
    background: sedad.white,
    foreground: sedad.ink,
    card: sedad.paper,
    cardForeground: sedad.ink,
    primary: sedad.blue,
    primaryForeground: sedad.white,
    secondary: sedad.wash,
    secondaryForeground: sedad.ink,
    muted: sedad.wash,
    mutedForeground: sedad.muted,
    accent: sedad.wash,
    accentForeground: sedad.ink,
    destructive: sedad.danger,
    destructiveForeground: sedad.white,
    border: sedad.line,
    input: sedad.line,
  },
  radius: radius.card,
};

export default colors;
