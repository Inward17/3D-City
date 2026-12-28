const ink = {
  50: '#f7f8f3', 100: '#f2f3ee', 200: '#dfe3da', 300: '#c6cdc1', 400: '#84918a', 500: '#5c6962',
  600: '#47534d', 700: '#34403a', 800: '#222b27', 900: '#17201c', 950: '#101614'
};
const accent = {
  50: '#eff7fb', 100: '#dbecf5', 200: '#b9dbec', 300: '#7cc4ea', 400: '#38a8e0', 500: '#0b7fbd',
  600: '#0369a1', 700: '#075783', 800: '#0b4869', 900: '#0f3d58', 950: '#0a2739'
};

/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['"IBM Plex Sans"', 'Segoe UI', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'ui-monospace', 'Consolas', 'monospace'],
        display: ['Archivo', 'Arial Narrow', 'Helvetica Neue', 'Arial', 'sans-serif'],
        plex: ['"IBM Plex Sans"', 'Segoe UI', 'system-ui', 'sans-serif'],
        plexmono: ['"IBM Plex Mono"', 'ui-monospace', 'Consolas', 'monospace']
      },
      // The landing page's paper and ink, as the ramp the whole app is built
      // from: greys that lean green, like a drafting sheet, and one blue.
      colors: { slate: ink, gray: ink, sky: accent },
      // A drawing's corners are cut, not moulded.
      borderRadius: { DEFAULT: '2px', md: '3px', lg: '4px', xl: '6px', '2xl': '8px' },
      animation: {
        'fade-in': 'fadeIn 0.6s ease-out',
      },
      keyframes: {
        fadeIn: {
          '0%': { opacity: '0', transform: 'translateY(20px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        }
      }
    },
  },
  plugins: [],
};