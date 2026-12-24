/**
 * 底层环境光场：纯净宣纸米白 + 顶部几乎不可感知的暖白天光渐变。
 * 不使用任何彩色光斑或模糊圆球。
 */
export default function AmbientBackground() {
  return (
    <div className="ambient-field" aria-hidden="true">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[46vh]"
        style={{ background: 'linear-gradient(180deg, #F8F6F0 0%, rgba(242,239,231,0) 100%)' }}
      />
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: 'linear-gradient(180deg, rgba(248,246,240,0.55) 0%, rgba(244,241,234,0) 34%, rgba(242,239,231,0.55) 100%)' }}
      />
    </div>
  );
}
