import type { Config } from 'tailwindcss'

export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'rgb(var(--vws-bg) / <alpha-value>)',
        surface: 'rgb(var(--vws-surface) / <alpha-value>)',
        'surface-2': 'rgb(var(--vws-surface-2) / <alpha-value>)',
        'surface-3': 'rgb(var(--vws-surface-3) / <alpha-value>)',
        border: 'rgb(var(--vws-border) / <alpha-value>)',
        'border-strong': 'rgb(var(--vws-border-strong) / <alpha-value>)',
        fg: 'rgb(var(--vws-fg) / <alpha-value>)',
        muted: 'rgb(var(--vws-muted) / <alpha-value>)',
        accent: 'rgb(var(--vws-accent) / <alpha-value>)',
        'accent-fg': 'rgb(var(--vws-accent-fg) / <alpha-value>)',
        success: 'rgb(var(--vws-success) / <alpha-value>)',
        warning: 'rgb(var(--vws-warning) / <alpha-value>)',
        danger: 'rgb(var(--vws-danger) / <alpha-value>)',
      },
      borderRadius: {
        md: 'var(--vws-radius-md)',
        lg: 'var(--vws-radius-lg)',
      },
      fontFamily: {
        sans: ['var(--vws-font-sans)'],
        mono: ['var(--vws-font-mono)'],
      },
      boxShadow: {
        panel: 'var(--vws-shadow-panel)',
        pop: 'var(--vws-shadow-pop)',
      },
      transitionTimingFunction: {
        smooth: 'cubic-bezier(0.22, 1, 0.36, 1)',
      },
    },
  },
  plugins: [],
} satisfies Config
