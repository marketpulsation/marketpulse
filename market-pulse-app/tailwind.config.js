module.exports = {
  darkMode: 'class',
  content: ['./www/index.html'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
        mono: ['JetBrains Mono', 'monospace'],
      },
      colors: {
        slate: { 500: '#76869d', 850: '#151e2e', 900: '#0f172a', 950: '#090d16' },
        bull: { DEFAULT: '#10b981', light: '#34d399', dark: '#059669', bg: 'rgba(16, 185, 129, 0.12)' },
        bear: { DEFAULT: '#f43f5e', light: '#fb7185', dark: '#e11d48', bg: 'rgba(244, 63, 94, 0.12)' },
      },
    },
  },
};
