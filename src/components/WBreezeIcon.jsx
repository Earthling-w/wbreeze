/**
 * 写清风 · WBreeze 专属矢量图标
 * 米白液态玻璃圆角方砖 + 手写体「W」（末笔收尾化为钢笔尖）+ 朱红小方印
 */
export default function WBreezeIcon({ size = 38, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="写清风 WBreeze"
    >
      <defs>
        <linearGradient id="wbTile" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset="0.48" stopColor="#FCF7EC" />
          <stop offset="1" stopColor="#EFE4D2" />
        </linearGradient>
        <linearGradient id="wbInk" x1="14" y1="20" x2="52" y2="42" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#3A3631" />
          <stop offset="0.6" stopColor="#2A2723" />
          <stop offset="1" stopColor="#201E1B" />
        </linearGradient>
        <filter id="wbShadow" x="0" y="0" width="64" height="68" filterUnits="userSpaceOnUse">
          <feDropShadow dx="0" dy="3" stdDeviation="3" floodColor="#4A3C28" floodOpacity="0.22" />
        </filter>
        <filter id="wbSealShadow" x="40" y="40" width="22" height="22" filterUnits="userSpaceOnUse">
          <feDropShadow dx="0" dy="1" stdDeviation="1.2" floodColor="#6B2019" floodOpacity="0.36" />
        </filter>
      </defs>

      {/* 液态玻璃方砖 */}
      <rect
        x="3"
        y="3"
        width="58"
        height="58"
        rx="17"
        fill="url(#wbTile)"
        stroke="rgba(255,255,255,0.94)"
        strokeWidth="1.4"
        filter="url(#wbShadow)"
      />
      {/* 顶部内高光 */}
      <path
        d="M11 40C11.8 22.5 22 11.8 39.5 10.6"
        stroke="rgba(255,255,255,0.62)"
        strokeWidth="1.6"
        strokeLinecap="round"
      />

      {/* 手写体 W：一笔灵动舒展 */}
      <path
        d="M14.4 21.6C15.9 30.4 18.4 40.2 21.9 45.4C25.4 50.6 26.9 44.4 28.9 37.2C30.9 30 32.4 25 34.4 25C36.4 25 37.9 33 39.9 38.4C41.9 43.8 43.4 44.6 45.6 39.4C47.4 35.2 48.8 28.4 50 22.4"
        stroke="url(#wbInk)"
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* 笔尖收尾：极简钢笔尖 */}
      <path
        d="M58.5 9.4C59.7 11.2 59 13.5 57.4 15.1L51.3 21.2C50.3 22.2 48.7 22.2 47.7 21.2C46.7 20.2 46.7 18.6 47.7 17.6L53.8 11.5C55 10.3 57.2 9.1 58.5 9.4Z"
        fill="#FDFAF2"
        stroke="#D9B982"
        strokeWidth="1"
        strokeLinejoin="round"
      />
      {/* 香槟金细环 */}
      <circle cx="50.2" cy="18.7" r="2.1" stroke="#D9B982" strokeWidth="0.7" opacity="0.9" />
      {/* 金色气孔圆点 */}
      <circle cx="55.1" cy="13" r="0.95" fill="#D9B982" />
      {/* 极细笔缝 */}
      <path d="M54.4 13.8L57.6 10.6" stroke="#D9B982" strokeWidth="0.62" strokeLinecap="round" />

      {/* 朱红小方印 */}
      <g filter="url(#wbSealShadow)">
        <rect x="44.6" y="44.6" width="11.6" height="11.6" rx="2.1" fill="#B83B32" />
        <rect
          x="46.2"
          y="46.2"
          width="8.4"
          height="8.4"
          rx="1.2"
          stroke="rgba(255,246,235,0.5)"
          strokeWidth="0.55"
        />
        <text
          x="50.4"
          y="53.1"
          textAnchor="middle"
          fontFamily="KaiTi, STKaiti, serif"
          fontSize="7.4"
          fill="rgba(255,247,238,0.94)"
        >
          风
        </text>
      </g>
    </svg>
  );
}
