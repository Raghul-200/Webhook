const wires = [
  "M-120 110 H90 Q122 110 122 142 V218 Q122 250 154 250 H278 Q310 250 310 282 V350",
  "M406 -100 V120 Q406 152 438 152 H534 Q566 152 566 184 V284 Q566 316 534 316 H406 V360",
  "M-120 486 H92 Q124 486 124 454 V432 Q124 400 156 400 H310",
  "M410 400 H624 Q656 400 656 368 V254 Q656 222 688 222 H850",
  "M310 450 V504 Q310 536 278 536 H188 Q156 536 156 568 V660 Q156 692 124 692 H-120",
  "M410 450 V552 Q410 584 442 584 H540 Q572 584 572 616 V950",
];

const nodes = [
  {
    x: 122,
    y: 178,
    d: "M-7 -15H-10Q-15 -15 -15 -10V-5Q-15 0 -20 0Q-15 0 -15 5V10Q-15 15 -10 15H-7 M7 -15H10Q15 -15 15 -10V-5Q15 0 20 0Q15 0 15 5V10Q15 15 10 15H7",
  },
  { x: 566, y: 230, d: "M-19 0H-10L-4 -15L4 15L10 0H19" },
  { x: 156, y: 620, d: "M-9 -10L-20 0L-9 10M9 -10L20 0L9 10M4 -16L-4 16" },
  { x: 500, y: 584, d: "M3 -18L-14 3H-2L-4 18L14 -4H2Z" },
];

export default function EventMap() {
  return (
    <div className="event-art" aria-hidden="true">
      <svg
        viewBox="0 40 720 720"
        fill="none"
        className="map"
      >
        <defs>
          <linearGradient id="tile" x2="0" y2="1">
            <stop stopColor="#fff" />
            <stop offset="1" stopColor="#e8efff" />
          </linearGradient>
          <pattern
            id="dots"
            width="24"
            height="24"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="1.5" cy="1.5" r="1.25" fill="#fff" opacity=".25" />
          </pattern>
        </defs>
        <rect x="-650" y="-700" width="2020" height="2200" fill="url(#dots)" />
        <g stroke="#b5dfff" opacity=".26" strokeWidth="1.5">
          <path d="M250 -300V93Q250 126 217 126H-100M-100 315H179Q210 315 210 346V760Q210 792 242 792H305Q338 792 338 825V1100M472 -300V20Q472 50 502 50H860M860 504H563Q530 504 530 471V406Q530 371 565 371H607Q638 371 638 340V-100M465 1100V700Q465 668 497 668H870" />
        </g>
        {wires.map((d, i) => (
          <g key={d}>
            <path d={d} stroke="#94caff" strokeWidth="2.2" />
            <path
              d={d}
              pathLength="100"
              className="signal"
              stroke="white"
              strokeWidth="4"
              strokeLinecap="round"
              strokeDasharray="4 96"
              style={{ animationDelay: -i * 0.74 + "s" }}
            />
          </g>
        ))}
        {nodes.map(({ x, y, d }) => (
          <g key={d} transform={`translate(${x} ${y})`}>
            <rect
              x="-41"
              y="-37"
              width="82"
              height="82"
              rx="19"
              fill="#113ac6"
              stroke="#85b5ff"
            />
            <rect
              x="-41"
              y="-41"
              width="82"
              height="82"
              rx="19"
              fill="#345cf1"
              stroke="#b7daff"
              strokeWidth="1.75"
            />
            <path
              d={d}
              stroke="white"
              strokeWidth="3.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        ))}
        <g transform="translate(360 400)">
          <rect
            x="-117"
            y="-117"
            width="234"
            height="234"
            rx="66"
            fill="#5586ff"
            fillOpacity=".4"
            stroke="#88baff"
          />
          <rect
            x="-98"
            y="-98"
            width="196"
            height="196"
            rx="52"
            fill="#618bff"
            stroke="#afd3ff"
          />
          <rect
            x="-82"
            y="-76"
            width="164"
            height="164"
            rx="40"
            fill="#a9c3fd"
          />
          <rect
            x="-82"
            y="-82"
            width="164"
            height="164"
            rx="40"
            fill="url(#tile)"
            stroke="white"
            strokeWidth="3"
          />
          <image href="/favicon.svg" x="-54" y="-57" width="108" height="108" />
        </g>
      </svg>
    </div>
  );
}
