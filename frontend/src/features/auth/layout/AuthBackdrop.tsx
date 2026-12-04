import './AuthBackdrop.css';

/**
 * The line layer of the sign-in background: flowing curves (a nod to a
 * signal trace) and a sparse connected-node network in the corners, drawn in
 * `currentColor` so the `--auth-pattern` token sets its tone per theme.
 * Purely decorative — hidden from assistive technology, never interactive,
 * masked clear of the card, and dropped on phones and under high contrast
 * (AuthBackdrop.css). The gradient itself is the `auth-ground` class the
 * screen's root carries.
 */

const NODES_TOP: readonly (readonly [number, number])[] = [
  [96, 120], [188, 72], [262, 158], [170, 214], [338, 96], [60, 268], [290, 286],
];
const LINKS_TOP: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [0, 3], [2, 3], [1, 4], [2, 4], [3, 5], [3, 6], [2, 6],
];
const NODES_BOTTOM: readonly (readonly [number, number])[] = [
  [1180, 640], [1268, 712], [1352, 650], [1236, 800], [1330, 822], [1110, 760], [1404, 742],
];
const LINKS_BOTTOM: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [0, 5], [1, 3], [3, 4], [2, 6], [4, 6], [1, 4], [5, 3],
];

function Network({
  nodes,
  links,
}: {
  nodes: readonly (readonly [number, number])[];
  links: readonly (readonly [number, number])[];
}) {
  return (
    <g>
      {links.map(([a, b]) => {
        const [x1, y1] = nodes[a]!;
        const [x2, y2] = nodes[b]!;
        return <line key={`${String(a)}-${String(b)}`} x1={x1} y1={y1} x2={x2} y2={y2} />;
      })}
      {nodes.map(([cx, cy]) => (
        <circle key={`${String(cx)}-${String(cy)}`} cx={cx} cy={cy} r={3.5} className="fill-current" />
      ))}
    </g>
  );
}

export function AuthBackdrop() {
  return (
    <svg
      data-auth-backdrop
      className="auth-ground__pattern"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <g fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round">
        {/* Flowing curves along the lower edge and the upper right. */}
        <path d="M-40 720C180 640 360 820 600 760S1020 600 1480 690" />
        <path d="M-40 770C200 700 380 860 640 810S1060 660 1480 740" opacity={0.7} />
        <path d="M-40 820C220 760 420 890 690 860S1100 720 1480 800" opacity={0.45} />
        <path d="M820 -20C900 80 1040 120 1180 90S1400 40 1480 120" opacity={0.6} />
        <path d="M900 -20C980 60 1100 110 1230 120S1420 110 1480 180" opacity={0.4} />

        <Network nodes={NODES_TOP} links={LINKS_TOP} />
        <Network nodes={NODES_BOTTOM} links={LINKS_BOTTOM} />
      </g>
    </svg>
  );
}
