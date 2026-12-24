/**
 * 素雅玻璃旋钮：外圈 12 枚极细刻度 + 柔和 150ms 过渡。
 */
export default function GlassKnob({ label, value, onChange, size = 84, compact = false }) {
  const view = 92;
  const center = view / 2;
  const radius = 35;
  const circumference = 2 * Math.PI * radius;
  const trackLength = circumference * 0.75;
  const angle = -135 + value * 270;

  const ticks = Array.from({ length: 12 }, (_, index) => {
    const deg = 135 + (index * 270) / 11;
    const rad = (deg * Math.PI) / 180;
    const inner = radius + 4.5;
    const outer = radius + 7.5;
    return {
      x1: center + Math.cos(rad) * inner,
      y1: center + Math.sin(rad) * inner,
      x2: center + Math.cos(rad) * outer,
      y2: center + Math.sin(rad) * outer,
      major: index === 0 || index === 11
    };
  });

  return (
    <div className="flex flex-col items-center gap-1">
      <div className="glass-knob" style={{ width: size, height: size }}>
        <svg
          className="absolute inset-0"
          viewBox={`0 0 ${view} ${view}`}
          width={size}
          height={size}
          aria-hidden="true"
        >
          {ticks.map((tick, index) => (
            <line
              key={index}
              x1={tick.x1}
              y1={tick.y1}
              x2={tick.x2}
              y2={tick.y2}
              stroke="rgba(31,29,26,0.28)"
              strokeWidth={tick.major ? 1 : 0.7}
              strokeLinecap="round"
            />
          ))}
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke="rgba(31,29,26,0.08)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeDasharray={`${trackLength} ${circumference}`}
            transform={`rotate(135 ${center} ${center})`}
          />
          <circle
            cx={center}
            cy={center}
            r={radius}
            fill="none"
            stroke="rgba(31,29,26,0.5)"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeDasharray={`${trackLength * value} ${circumference}`}
            transform={`rotate(135 ${center} ${center})`}
          />
        </svg>
        <div className="glass-knob__core" style={{ inset: size * 0.14 }} />
        <div
          className="knob-pointer"
          style={{
            transform: `rotate(${angle}deg)`,
            transformOrigin: `50% ${size * 0.43}px`,
            height: size * 0.17
          }}
        />
        <span className="relative z-10 text-[11px] font-semibold numeric text-ink">
          {Math.round(value * 100)}
        </span>
      </div>
      <span className="text-[10px] text-ink-soft">{label}</span>
      {compact ? null : (
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          aria-label={label}
          className="wb-range w-[78px]"
        />
      )}
    </div>
  );
}
