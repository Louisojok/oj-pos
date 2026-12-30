/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: {
          50: '#f4f6fb',
          100: '#e7ebf5',
          200: '#cbd5e8',
          300: '#9fafd0',
          400: '#6c82b0',
          500: '#48608f',
          600: '#334874',
          700: '#26375c',
          800: '#16233f',
          900: '#0b1220'
        },
        // Primary brand colour: a clear, calm blue for money screens.
        brand: {
          50: '#eef5ff',
          100: '#d9e7ff',
          200: '#bbd4ff',
          300: '#8db7fd',
          400: '#5a94f8',
          500: '#3474ef',
          600: '#1f59d8',
          700: '#1a47b0',
          800: '#1b3d8d',
          900: '#1b3570'
        },
        mint: {
          50: '#ecfdf5',
          100: '#d1fae5',
          200: '#a7f3d0',
          300: '#6ee7b7',
          400: '#34d399',
          500: '#10b981',
          600: '#059669',
          700: '#047857',
          800: '#065f46',
          900: '#064e3b'
        }
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'Arial', 'sans-serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace']
      },
      boxShadow: {
        card: '0 1px 2px rgba(11,18,32,.05), 0 10px 28px -14px rgba(11,18,32,.20)',
        pop: '0 24px 60px -12px rgba(11,18,32,.35)'
      },
      keyframes: {
        'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
        'slide-up': { from: { opacity: '0', transform: 'translateY(10px) scale(.98)' }, to: { opacity: '1', transform: 'translateY(0) scale(1)' } }
      },
      animation: {
        'fade-in': 'fade-in .18s ease-out',
        'slide-up': 'slide-up .22s cubic-bezier(.2,.8,.2,1)'
      }
    }
  },
  plugins: []
};
