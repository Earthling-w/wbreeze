/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ivory: '#F4F1EA',
        paper: '#FCFBF7',
        ink: '#1F1D1A',
        'ink-soft': '#7A746B',
        seal: '#B83B32'
      },
      fontFamily: {
        sans: ['Inter', 'PingFang SC', 'Microsoft YaHei', 'system-ui', 'sans-serif'],
        display: ['Kaiti SC', 'KaiTi', 'STKaiti', 'Songti SC', 'SimSun', 'serif']
      },
      boxShadow: {
        glass: '0 14px 36px rgba(42,36,28,0.07)',
        float: '0 18px 46px rgba(42,36,28,0.10)'
      },
      borderRadius: {
        '4xl': '28px'
      },
      transitionTimingFunction: {
        glide: 'cubic-bezier(0.16, 1, 0.3, 1)'
      }
    }
  },
  plugins: []
};
