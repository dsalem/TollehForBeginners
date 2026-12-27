/** Lightweight opening position while the game renderer is still unloaded. */
export default function TableIllustration() {
  return (
    <svg className="table-art" viewBox="0 0 680 510" aria-hidden="true">
      <defs>
        <linearGradient id="timber" x2=".25" y2="1">
          <stop stopColor="#cd8852" />
          <stop offset=".22" stopColor="#8a4628" />
          <stop offset=".54" stopColor="#ae6035" />
          <stop offset="1" stopColor="#632c1c" />
        </linearGradient>
        <linearGradient id="linen" x2=".35" y2="1">
          <stop stopColor="#e6c99a" />
          <stop offset=".52" stopColor="#fff0ce" />
          <stop offset="1" stopColor="#ebcc9e" />
        </linearGradient>
        <linearGradient id="brass" x2="1" y2="0">
          <stop stopColor="#935625" />
          <stop offset=".4" stopColor="#ffdf8d" />
          <stop offset=".65" stopColor="#b27538" />
          <stop offset="1" stopColor="#f3d891" />
        </linearGradient>
        <radialGradient id="ivory" cx=".35" cy=".24" r=".76">
          <stop stopColor="#fffefa" />
          <stop offset=".8" stopColor="#ffefcf" />
          <stop offset=".95" stopColor="#d5ae79" />
          <stop offset="1" stopColor="#f3d4a6" />
        </radialGradient>
        <radialGradient id="onyx" cx=".32" cy=".2" r=".8">
          <stop stopColor="#556260" />
          <stop offset=".72" stopColor="#202c2a" />
          <stop offset=".93" stopColor="#101817" />
          <stop offset="1" stopColor="#60655b" />
        </radialGradient>
        <pattern id="grain" width="150" height="19" patternUnits="userSpaceOnUse">
          <path
            d="M0 2 Q42 0 75 3T150 2 M0 7 Q64 9 96 6T150 7 M0 11 Q50 10 85 13T150 11 M0 16H150"
            stroke="#542811"
            strokeOpacity=".22"
            fill="none"
          />
        </pattern>
        {[true, false].map((light) => (
          <g id={light ? "cream" : "charcoal"} key={String(light)}>
            <circle cy="4" r="22" fill="#27180b" opacity=".4" />
            <circle cy="2.5" r="21.5" fill={light ? "#a17749" : "#0b110f"} />
            <circle r="21.5" fill={light ? "url(#ivory)" : "url(#onyx)"} />
            <circle r="15.5" stroke={light ? "#a47a44" : "#050608"} opacity=".5" fill="none" />
            <circle cy="1" r="14.5" stroke="#fff" opacity=".23" fill="none" />
          </g>
        ))}
      </defs>
      <rect x="8" y="15" width="664" height="490" rx="14" fill="#391b12" />
      <rect
        x="8"
        y="5"
        width="664"
        height="490"
        rx="13"
        fill="url(#timber)"
        stroke="#e3ab6e"
        strokeWidth="2"
      />
      <rect x="9" y="6" width="662" height="488" rx="13" fill="url(#grain)" />
      <rect
        x="18"
        y="15"
        width="644"
        height="470"
        rx="6"
        fill="none"
        stroke="#e8bb78"
        strokeWidth="1.6"
      />
      {[0, 1].map((side) => (
        <g key={side} transform={`translate(${32 + side * 322},29)`}>
          <rect width="294" height="442" stroke="#542715" strokeWidth="7" fill="url(#linen)" />
          <rect
            x="-5"
            y="-5"
            width="304"
            height="452"
            stroke="#e1ae65"
            strokeWidth="1.5"
            fill="none"
          />
          {[0, 1].map((row) => (
            <g key={row} transform={row ? "translate(0,442) scale(1,-1)" : undefined}>
              {Array.from({ length: 6 }, (_, i) => {
                const n = side * 6 + i;
                const stones = (
                  !row
                    ? [5, 0, 0, 0, -3, 0, -5, 0, 0, 0, 0, 2]
                    : [-5, 0, 0, 0, 3, 0, 5, 0, 0, 0, 0, -2]
                )[n];
                return (
                  <g key={i} transform={`translate(${49 * i + 24.5},0)`}>
                    <path d="M-23 0H23L0 184Z" fill={(row + i) % 2 ? "#a23e2c" : "#234f47"} />
                    <path d="M-20 1L0 166L20 1" fill="none" stroke="#f5d799" opacity=".55" />
                    {Array.from({ length: Math.abs(stones) }, (_, k) => (
                      <use key={k} href={stones > 0 ? "#cream" : "#charcoal"} y={25 + 43 * k} />
                    ))}
                  </g>
                );
              })}
            </g>
          ))}
          <path d="M0 442V0H294" fill="none" stroke="#44180a" strokeWidth="10" opacity=".16" />
        </g>
      ))}
      <path d="M340 5V495" stroke="#411d10" strokeWidth="3" />
      {[90, 410].map((y) => (
        <g key={y} transform={`translate(340,${y})`}>
          <rect x="-10" y="-22" width="20" height="44" rx="2" fill="url(#brass)" stroke="#592917" />
          <path d="M-10 -8H10M-10 8H10" stroke="#6f421d" />
        </g>
      ))}
      {[0, 1].map((i) => (
        <g key={i} transform={`translate(${468 + i * 61},${248 + i * 7}) rotate(${i ? 14 : -11})`}>
          <rect x="-23" y="-19" width="46" height="46" rx="9" fill="#59321b" opacity=".45" />
          <rect x="-23" y="-21" width="46" height="46" rx="9" fill="#b68d5a" />
          <rect x="-23" y="-24" width="46" height="46" rx="9" fill="#fff8e7" />
          {[
            [0, 0],
            [-12, -12],
            [12, 12],
            [12, -12],
            [-12, 12],
          ]
            .slice(0, i ? 3 : 5)
            .map(([x, y]) => (
              <circle key={x + "-" + y} cx={x} cy={y - 1} r="4.3" fill="#86281b" />
            ))}
        </g>
      ))}
    </svg>
  );
}
