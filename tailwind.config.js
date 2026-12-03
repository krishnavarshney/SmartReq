/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './index.tsx', './src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans Variable"', '"IBM Plex Sans"', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      // One type scale for the whole app: meta 11, xs 12, body 13, title 15, display 20.
      fontSize: {
        meta: ['11px', { lineHeight: '16px' }],
        xs: ['12px', { lineHeight: '16px' }],
        body: ['13px', { lineHeight: '20px' }],
        title: ['15px', { lineHeight: '22px' }],
        display: ['20px', { lineHeight: '28px', letterSpacing: '-0.01em' }],
      },
      transitionTimingFunction: {
        DEFAULT: 'cubic-bezier(0.23, 1, 0.32, 1)',
        out: 'cubic-bezier(0.23, 1, 0.32, 1)',
      },
      colors: {
        background: 'hsl(var(--background) / <alpha-value>)',
        foreground: 'hsl(var(--foreground) / <alpha-value>)',
        card: 'hsl(var(--card) / <alpha-value>)',
        'card-foreground': 'hsl(var(--card-foreground))',
        popover: 'hsl(var(--popover) / <alpha-value>)',
        'popover-foreground': 'hsl(var(--popover-foreground))',
        primary: 'hsl(var(--primary) / <alpha-value>)',
        'primary-foreground': 'hsl(var(--primary-foreground))',
        secondary: 'hsl(var(--secondary) / <alpha-value>)',
        'secondary-foreground': 'hsl(var(--secondary-foreground))',
        muted: 'hsl(var(--muted) / <alpha-value>)',
        'muted-foreground': 'hsl(var(--muted-foreground) / <alpha-value>)',
        accent: 'hsl(var(--accent) / <alpha-value>)',
        'accent-foreground': 'hsl(var(--accent-foreground))',
        destructive: 'hsl(var(--destructive) / <alpha-value>)',
        'destructive-foreground': 'hsl(var(--destructive-foreground))',
        border: 'hsl(var(--border) / <alpha-value>)',
        input: 'hsl(var(--input) / <alpha-value>)',
        ring: 'hsl(var(--ring) / <alpha-value>)',
        success: 'hsl(var(--success) / <alpha-value>)',
        warning: 'hsl(var(--warning) / <alpha-value>)',
        info: 'hsl(var(--info) / <alpha-value>)',
        'success-text': 'var(--success-text)',
        'success-bg': 'var(--success-bg)',
        'warning-text': 'var(--warning-text)',
        'warning-bg': 'var(--warning-bg)',
        'info-text': 'var(--info-text)',
        'info-bg': 'var(--info-bg)',
        'destructive-text': 'var(--destructive-text)',
        'destructive-bg': 'var(--destructive-bg)',
        method: {
          get: 'hsl(var(--method-get) / <alpha-value>)',
          post: 'hsl(var(--method-post) / <alpha-value>)',
          put: 'hsl(var(--method-put) / <alpha-value>)',
          patch: 'hsl(var(--method-patch) / <alpha-value>)',
          delete: 'hsl(var(--method-delete) / <alpha-value>)',
          other: 'hsl(var(--method-other) / <alpha-value>)',
        },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      keyframes: {
        aurora: {
          from: { backgroundPosition: '0% 50%' },
          to: { backgroundPosition: '100% 50%' },
        },
        shimmer: {
          '0%': { transform: 'translateX(-100%)' },
          '100%': { transform: 'translateX(100%)' },
        },
        'fade-in': { from: { opacity: 0 }, to: { opacity: 1 } },
        'scale-in': { from: { opacity: 0, transform: 'scale(0.95)' }, to: { opacity: 1, transform: 'scale(1)' } },
        'slide-up-and-fade': { from: { opacity: 0, transform: 'translateY(4px)' }, to: { opacity: 1, transform: 'translateY(0)' } },
        'toast-in': { from: { opacity: 0, transform: 'translateX(100%)' }, to: { opacity: 1, transform: 'translateX(0)' } },
        'toast-out': { from: { opacity: 1, transform: 'translateX(0)' }, to: { opacity: 0, transform: 'translateX(100%)' } },
        'button-glow': {
          '0%, 100%': { boxShadow: '0 0 0 0 hsl(var(--primary) / 0)' },
          '50%': { boxShadow: '0 0 0 4px hsl(var(--primary) / 0.25)' },
        },
      },
      animation: {
        aurora: 'aurora 40s ease-in-out infinite alternate',
        shimmer: 'shimmer 1.5s infinite',
        'fade-in': 'fade-in 0.3s ease-out forwards',
        'scale-in': 'scale-in 0.2s ease-out forwards',
        'slide-up-and-fade': 'slide-up-and-fade 0.3s ease-out forwards',
        'toast-in': 'toast-in 0.3s ease-out forwards',
        'toast-out': 'toast-out 0.3s ease-in forwards',
        'button-glow': 'button-glow 2s ease-in-out infinite',
      },
    },
  },
  plugins: [
    // `touch:` applies on coarse pointers (phones, tablets) to enlarge tap targets.
    ({ addVariant }) => {
      addVariant('touch', '@media (pointer: coarse)');
      addVariant('hover-device', '@media (hover: hover) and (pointer: fine)');
    },
  ],
};
