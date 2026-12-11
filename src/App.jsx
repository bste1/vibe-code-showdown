import { useState, useEffect, useRef, useId } from "react";
import { supabase, fetchAllRows, withRetry } from "./supabase";
import { computeResults, placeResults } from "./scoring";
import {
  ADD_TIME_MS,
  DEFAULT_TIMER_CFG,
  TIMER_STEP_MS,
  clampDuration,
  formatClock,
  freshLive,
  normalizeTimerCfg,
  reduceLive,
  remainingAt,
  syncFromHost,
  toBroadcast,
} from "./live";

/* ─── DATA ─────────────────────────────────────────────────────── */
const CATEGORIES = [
  {
    id: "c1",
    icon: "01",
    name: "Depth",
    desc: "How far the thinking goes beyond the surface idea",
    guide:
      "How deeply is the program thought through: the data itself, where it comes from, how it's collected, and why the buyer needs it?",
    rubric: [
      "1 – Surface-level idea, no detail",
      "2 – Some detail, mostly hand-waving",
      "3 – Solid thinking on the core pieces",
      "4 – Well reasoned across source, collection, and buyer",
      "5 – Expert-level depth, anticipates the hard questions",
    ],
  },
  {
    id: "c2",
    icon: "02",
    name: "Uniqueness",
    desc: "Stands out from every other proposal a buyer sees",
    guide:
      "Will this program stand out in a sea of other proposals our buyers receive?",
    rubric: [
      "1 – Blends in, buyers have likely seen it a hundred times",
      "2 – Slight twist on a familiar pitch",
      "3 – Some differentiation, still easy to pass over",
      "4 – Clearly stands out from the pile",
      "5 – One of a kind, impossible to ignore",
    ],
  },
  {
    id: "c3",
    icon: "03",
    name: "Completeness",
    desc: "Every part of the program is defined, end to end",
    guide:
      "Is every part of the program defined: what the data is, who buys it, pricing, quality, legal and compliance, delivery?",
    rubric: [
      "1 – One-line idea, nothing defined",
      "2 – Light bits and pieces of the program described, with serious holes",
      "3 – Partially complete, not yet presentable to a buyer but digestible",
      "4 – Mostly complete, small holes. Most edge cases covered",
      "5 – Nearly perfect, with minor details and polishing touches remaining. Ready for buyer review",
    ],
  },
  {
    id: "c4",
    icon: "04",
    name: "Importance",
    desc: "How big a problem it solves, in general and for data buyers",
    guide:
      "How big a problem does this solve, both in general and for the buyers of the data?",
    rubric: [
      "1 – Solves a non-problem",
      "2 – Small problem, nice to have at best",
      "3 – Real problem, moderate impact",
      "4 – Big problem, high value to buyers and beyond",
      "5 – Huge problem, a must-solve for buyers and beyond",
    ],
  },
  {
    id: "c5",
    icon: "05",
    name: "AI Sloppiness",
    desc: "Vibe-coded slop, or curated to pack a punch? 5 means no slop",
    guide:
      "Is this vibe-coded slop, or did you curate everything to pack a punch? Using AI is encouraged. Just don't make us the first filter for your work, and don't stuff extra filler in there.",
    rubric: [
      "1 – Full of slop, vibe coded through and through",
      "2 – Mostly slop, a few human touches",
      "3 – Mixed: some real curation, some filler",
      "4 – Mostly curated, a little filler left",
      "5 – No slop: every part curated to pack a punch",
    ],
  },
];

const CEO_NAME = "Ben";

const INITIAL_PEOPLE = [
  "Alexandru",
  "Andrea",
  "Claude",
  "Evan",
  "Jenny",
  "Jonah",
  "Kelvin",
  "Liviu",
  "Mildred",
  "Paolo",
  "Paul",
  "Rod",
  "Rosie",
  "Sam",
  "Sharmaine",
  "Shell",
  "Taylor",
  "Violex",
];

// Sent in on show day (Dec 10). Also applied over a list the host's browser
// saved before these arrived: see loadPenalties.
const PENALTIES_REV = 3;
const REV3_PENALTIES = { "Violex": "Balut" };
const REV2_PENALTIES = {
  "Rod": "Balut",
  "Jenny": "Silkworm pupae",
  "Alexandru": "Sardinia's Casu Marzu (maggot cheese)",
  "Jonah": "1/2 lb maggot cheese + 1/2 lb blue cheese",
  "Andrea": "4 skewers of grilled coagulated pig's blood (unseasoned)",
  "Claude": "Papaitan (bitter innards soup with bile)",
  "Kelvin": "Sardinia's Casu Marzu (maggot cheese) with a glass of kiwi juice on the side",
  "Liviu": "1 unseasoned boiled pig's brain",
  "Paolo": "Balut with a maggot cheese smoothie",
  "Sharmaine": "Balut served in a pork liver wrap (unseasoned)",
  "Shell": "Balut",
};

// What last place has to eat. Names without one get filled in on the day.
const DEFAULT_PENALTIES = {
  "Ben": "Strawberry ice cream from Salt & Straw",
  "Taylor": "2 XL raw red onions",
  "Sam": "3 roasted lizards (unflavored, skin still attached) + the cheesy part of yogurt",
  "Mildred": "1 frog: boiled, unflavored, no sauce, not skinned",
  "Rosie": "1 tarantula: cooked, unflavored, unfried, still hairy",
  "Evan": "1 lb of fish eyeballs, uncooked and unseasoned",
  "Paul": "1 balut",
  ...REV2_PENALTIES,
  ...REV3_PENALTIES,
};

// These people compete and can come last, but can't take first, second or
// third. If their score puts them there, the next person moves up.
const NO_PODIUM = ["Sam", CEO_NAME];

// Pitches first, ahead of the wheel. The wheel orders everyone else.
const FIRST_UP = ["Sam", "Sammy"];
const goesFirst = (name) => FIRST_UP.some((f) => f.toLowerCase() === name.trim().toLowerCase());

const revealedKey = (sid) => `tk_revealed_${sid}`;
// v2: lists saved under the first key could have been overwritten with the
// names of an older session, so those are left behind.
const PEOPLE_KEY = "tk_people_2026_12_v2";
const PENALTIES_KEY = "tk_penalties_2026_12";
const PENALTIES_REV_KEY = "tk_penalties_rev";

function loadSaved(key, fallback, isValid) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (isValid(saved)) return saved;
  } catch { /* unreadable: use the built-in list */ }
  return fallback;
}

// The setup list: the host's saved edits, or the built-in roster.
function loadPeople() {
  return loadSaved(PEOPLE_KEY, INITIAL_PEOPLE, (v) => Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === "string"));
}

// The host's saved penalties win, except that a list saved before a later
// batch came in gets that batch laid over it (once).
function loadPenalties() {
  const saved = loadSaved(PENALTIES_KEY, null, (v) => v && typeof v === "object" && !Array.isArray(v));
  if (!saved) return DEFAULT_PENALTIES;
  let rev = 1;
  try {
    rev = Number(localStorage.getItem(PENALTIES_REV_KEY)) || 1;
  } catch { /* treat as an old list */ }
  return { ...saved, ...(rev < 2 ? REV2_PENALTIES : {}), ...(rev < 3 ? REV3_PENALTIES : {}) };
}

// Tenkara palette — restrained blueprint system: blue tints + clay, black text
const AVATAR_COLORS = [
  "#8FA0FF",
  "#FFFAD0",
  "#6E84FF",
  "#C7CEFF",
  "#5B73FF",
  "#E6E2C0",
  "#A8B4FF",
  "#7C8FFF",
  "#9AA8FF",
  "#B9C2FF",
  "#6478F5",
  "#D6DBFF",
  "#8294FF",
  "#EFEAC4",
  "#7184FF",
  "#AEB9FF",
  "#5F77F5",
  "#CDD4FF",
  "#9DABFF",
  "#7E91FF",
];

const SAD_QUOTES = [
  '"Somebody had to. Thank you for your service."',
  '"Technically, you are first from the bottom."',
  '"We believed in you. Briefly."',
  '"The shirt will go nicely with the aftertaste."',
  '"Chew slowly. Everyone is watching."',
];

// Prizes for the top three. Everyone else takes home the shirt.
// `short` goes on the sealed cards and countdowns; the rest is the reveal.
const PRIZES = {
  1: {
    place: "First Place",
    short: "The Trip",
    color: "#FFFAD0",
    title: "A Week Anywhere on Earth",
    cap: "Up to $8,500",
    line: "Seven days for you and a plus-one, anywhere in the world.",
    perks: ["Airfare, lodging, food, childcare: covered", "Up to $8,500 total", "Redeem within a year", "PTO included, your balance untouched"],
    quip: "Pick somewhere with bad wifi.",
  },
  2: {
    place: "Second Place",
    short: "Ben's Credit Card",
    color: "#C7CEFF",
    title: "Ben's Credit Card",
    cap: "$2,500 to splurge",
    line: "A shopping day at the mall. $2,500 on whatever your dear heart desires.",
    perks: ["One shopping day", "$2,500 limit", "Your call what it buys"],
    quip: "He will try not to look at the receipt.",
  },
  3: {
    place: "Third Place",
    short: "The Feast",
    color: "#8FA0FF",
    title: "A Feast on Ben",
    cap: "Up to $1,500",
    line: "You, a plus-one and a few close friends, all expenses paid, at a nice-ass place.",
    perks: ["Michelin star, experimental, whatever", "$1,500 limit", "All expenses paid"],
    quip: "Order the thing nobody can pronounce.",
  },
};

const ordinal = (n) => {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] || "th"}`;
};
// The prize intro, one full screen each: scratch, count down, reveal.
const PRIZE_STEPS = [
  { key: "third", rank: 3, foil: "bronze", tag: "Third Place", question: "What does third place take home?", tease: "Third place takes home…", next: "Next: second place" },
  { key: "second", rank: 2, foil: "silver", tag: "Second Place", question: "And second place?", tease: "Second place takes home…", next: "Next: the grand prize" },
  { key: "first", rank: 1, foil: "gold", tag: "First Place", question: "The grand prize.", tease: "First place wins…", next: "One more thing…" },
  { key: "shirt", rank: null, foil: "red", tag: "Everyone Else", question: "Surprise. Everyone is a winner.", sub: "Fourth place through last place: nobody goes home empty-handed.", tease: "Everyone else wins…", next: "See the full lineup" },
];
const PRIZE_SCRATCH_AT = 0.75; // about three swipes across the big foil

const SHIRT_PRIZE = "Participation Trophy T-Shirt";

const TIMER_CFG_KEY = "tk_timer_cfg";
// Database-change channels get a fresh topic every time. Reusing a topic right
// after leaving it returns the old, closing channel, which then never joins.
let channelSeq = 0;
const liveKey = (sid) => `tk_live_${sid}`;
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

function initials(name) {
  return name
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* ─── CONFETTI (massive version) ─────────────────────────────── */
function Confetti({ active }) {
  const canvasRef = useRef(null);
  const animRef = useRef(null);
  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
    const colors = ["#0011FF","#FFFAD0","#2D4BFF","#8FA0FF","#FFFFFF","#5B73FF","#C7CEFF","#0011FF","#E6E2C0","#6E84FF"];
    const makePiece = () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * canvas.height,
      vx: (Math.random() - 0.5) * 12,
      vy: Math.random() * 4 + 2,
      r: Math.random() * 12 + 4,
      color: colors[Math.floor(Math.random() * colors.length)],
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.4,
      type: Math.floor(Math.random() * 4),
      wobble: Math.random() * 10,
      wobbleSpeed: Math.random() * 0.1 + 0.03,
    });
    const pieces = Array.from({ length: 500 }, makePiece);
    let frame = 0;
    const draw = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      frame++;
      pieces.forEach((p, i) => {
        p.wobble += p.wobbleSpeed;
        ctx.save();
        ctx.translate(p.x + Math.sin(p.wobble) * 3, p.y);
        ctx.rotate(p.angle);
        ctx.globalAlpha = Math.min(1, Math.max(0, 1 - (p.y - canvas.height + 100) / 100));
        ctx.fillStyle = p.color;
        if (p.type === 0) { ctx.fillRect(-p.r/2, -p.r/2, p.r, p.r * 0.5); }
        else if (p.type === 1) { ctx.beginPath(); ctx.arc(0, 0, p.r/2, 0, Math.PI * 2); ctx.fill(); }
        else if (p.type === 2) { ctx.fillRect(-p.r/2, -1, p.r, 3); }
        else {
          ctx.beginPath();
          for (let j = 0; j < 5; j++) {
            const a = (j * 4 * Math.PI) / 5 - Math.PI / 2;
            ctx[j === 0 ? "moveTo" : "lineTo"](Math.cos(a) * p.r * 0.5, Math.sin(a) * p.r * 0.5);
          }
          ctx.closePath(); ctx.fill();
        }
        ctx.restore();
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.04;
        p.vx *= 0.995;
        p.angle += p.spin;
        if (p.y > canvas.height + 50) {
          Object.assign(pieces[i], makePiece());
          pieces[i].y = -20 - Math.random() * 50;
        }
      });
      animRef.current = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(animRef.current);
  }, [active]);
  if (!active) return null;
  return <canvas ref={canvasRef} style={{ position: "fixed", inset: 0, pointerEvents: "none", zIndex: 9999 }} />;
}

/* ─── BIG COUNTDOWN ──────────────────────────────────────────── */
/* ─── PRIZE ART (one small animated scene per prize) ─────────── */
const REDUCED_MOTION =
  typeof window !== "undefined" && !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Counts from 0 up to `target` once, easing out. Timer-driven so it still
// finishes in a tab that isn't being painted.
function useCountUp(target, ms = 2200, delay = 600) {
  const [n, setN] = useState(REDUCED_MOTION ? target : 0);
  useEffect(() => {
    if (REDUCED_MOTION) return undefined;
    let tick = null;
    const wait = setTimeout(() => {
      const t0 = Date.now();
      tick = setInterval(() => {
        const p = Math.min((Date.now() - t0) / ms, 1);
        setN(Math.round(target * (1 - Math.pow(1 - p, 3))));
        if (p >= 1) clearInterval(tick);
      }, 40);
    }, delay);
    return () => {
      clearTimeout(wait);
      if (tick) clearInterval(tick);
    };
  }, [target, ms, delay]);
  return n;
}

const ART_VIEWBOX = "0 0 400 260";
const artSvg = { display: "block", width: "100%", height: "100%", overflow: "visible" };

// First place: a plane circling a spinning globe. The plane is drawn twice,
// once behind the globe and once in front (clipped to the near half of the orbit).
function TripArt() {
  const id = useId().replace(/:/g, "");
  const orbit = "M 40 130 A 160 46 0 1 0 360 130 A 160 46 0 1 0 40 130";
  const plane = (
    <g transform={REDUCED_MOTION ? "translate(300 168) rotate(-20)" : undefined}>
      {!REDUCED_MOTION && <animateMotion dur="7s" repeatCount="indefinite" rotate="auto" path={orbit} />}
      <path
        transform="scale(1.5)"
        d="M14 0 L4 -2 L-2 -11 L-6 -11 L-3 -2 L-10 -1.5 L-13 -5 L-15 -5 L-13.5 0 L-15 5 L-13 5 L-10 1.5 L-3 2 L-6 11 L-2 11 L4 2 Z"
        fill="#FFFAD0"
        stroke="#050505"
        strokeWidth="0.8"
        strokeLinejoin="round"
      />
    </g>
  );
  const sparkle = "M0 -7 L1.6 -1.6 L7 0 L1.6 1.6 L0 7 L-1.6 1.6 L-7 0 L-1.6 -1.6 Z";
  return (
    <svg viewBox={ART_VIEWBOX} style={artSvg}>
      <defs>
        <radialGradient id={`${id}-sea`} cx="38%" cy="32%" r="80%">
          <stop offset="0%" stopColor="#3D55FF" />
          <stop offset="55%" stopColor="#0011FF" />
          <stop offset="100%" stopColor="#000A8C" />
        </radialGradient>
        <clipPath id={`${id}-globe`}>
          <circle cx="200" cy="130" r="78" />
        </clipPath>
        <clipPath id={`${id}-near`}>
          <rect x="-60" y="130" width="520" height="220" />
        </clipPath>
      </defs>

      <circle cx="200" cy="130" r="104" fill="#0011FF" opacity="0.18" />
      {[[52, 44, 0], [352, 58, 0.6], [338, 214, 1.1], [66, 208, 1.5]].map(([x, y, d]) => (
        <g key={`${x}-${y}`} transform={`translate(${x} ${y})`}>
          <path className="tk-twinkle" style={{ animationDelay: `${d}s` }} d={sparkle} fill="#FFFAD0" />
        </g>
      ))}

      <g transform="rotate(-18 200 130)">
        <path className="tk-orbit" d={orbit} fill="none" stroke="#FFFAD0" strokeOpacity="0.45" strokeWidth="1.5" />
        {plane}
      </g>

      <circle cx="200" cy="130" r="78" fill={`url(#${id}-sea)`} />
      <g clipPath={`url(#${id}-globe)`} fill="none" stroke="#FFFAD0" strokeWidth="1.2" strokeOpacity="0.5">
        <path d="M118 130 Q200 152 282 130" />
        <path d="M128 92 Q200 112 272 92" />
        <path d="M128 168 Q200 190 272 168" />
        <path d="M150 62 Q200 76 250 62" />
        <path d="M150 198 Q200 214 250 198" />
        {[0, -1.5, -3, -4.5].map((d) => (
          <ellipse key={d} className="tk-meridian" style={{ animationDelay: `${d}s` }} cx="200" cy="130" rx="78" ry="78" vectorEffect="non-scaling-stroke" />
        ))}
      </g>
      <circle cx="200" cy="130" r="78" fill="none" stroke="#FFFAD0" strokeWidth="2.5" />

      <g transform="rotate(-18 200 130)" clipPath={`url(#${id}-near)`}>
        <path className="tk-orbit" d={orbit} fill="none" stroke="#FFFAD0" strokeOpacity="0.85" strokeWidth="1.5" />
        {plane}
      </g>
    </svg>
  );
}

// Second place: Ben's card, the charge climbing to the limit, the receipt
// printing out from under it, then the stamp.
function CardArt() {
  const id = useId().replace(/:/g, "");
  const spent = useCountUp(2500, 2200, 700);
  return (
    <svg viewBox={ART_VIEWBOX} style={artSvg}>
      <defs>
        <linearGradient id={`${id}-card`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#2D4BFF" />
          <stop offset="60%" stopColor="#0011FF" />
          <stop offset="100%" stopColor="#000A8C" />
        </linearGradient>
        <clipPath id={`${id}-clip`}>
          <rect x="60" y="30" width="230" height="144" rx="14" />
        </clipPath>
      </defs>

      {/* shopping bags */}
      <g className="tk-bag" style={{ animationDelay: "0.2s" }}>
        <path d="M322 196 q0 -20 14 -20 q14 0 14 20" fill="none" stroke="#FFFAD0" strokeWidth="3" />
        <rect x="312" y="194" width="48" height="54" rx="3" fill="#FFFAD0" />
        <rect x="312" y="194" width="48" height="10" fill="#E6E2C0" />
      </g>
      <g className="tk-bag" style={{ animationDelay: "0.7s" }}>
        <path d="M358 212 q0 -14 10 -14 q10 0 10 14" fill="none" stroke="#8FA0FF" strokeWidth="3" />
        <rect x="350" y="210" width="36" height="38" rx="3" fill="#8FA0FF" />
        <rect x="350" y="210" width="36" height="8" fill="#6E84FF" />
      </g>

      {/* receipt, printing out from behind the card */}
      <g className="tk-print">
        <path d="M112 150 H248 V246 l-8.5 6 l-8.5 -6 l-8.5 6 l-8.5 -6 l-8.5 6 l-8.5 -6 l-8.5 6 l-8.5 -6 l-8.5 6 l-8.5 -6 l-8.5 6 l-8.5 -6 l-8.5 6 l-8.5 -6 l-8.5 6 l-8.5 -6 Z" fill="#FFFAD0" />
        <g stroke="#050505" strokeOpacity="0.55" strokeWidth="3" strokeLinecap="round">
          <path d="M126 190 H190 M216 190 H234" />
          <path d="M126 203 H176 M216 203 H234" />
          <path d="M126 216 H198 M216 216 H234" />
        </g>
        <text x="126" y="238" fontFamily="var(--font-mono)" fontWeight="700" fontSize="11" fill="#050505">TOTAL</text>
        <text x="234" y="238" textAnchor="end" fontFamily="var(--font-mono)" fontWeight="700" fontSize="11" fill="#FF0202">OUCH</text>
      </g>

      {/* the card */}
      <g className="tk-card-wob">
        <rect x="60" y="30" width="230" height="144" rx="14" fill={`url(#${id}-card)`} stroke="#FFFAD0" strokeWidth="2" />
        <g clipPath={`url(#${id}-clip)`}>
          <path className="tk-shine" d="M-10 30 L40 30 L0 174 L-50 174 Z" fill="#FFFFFF" opacity="0.22" />
        </g>
        <circle cx="84" cy="56" r="8" fill="none" stroke="#FFFAD0" strokeWidth="2.5" />
        <circle cx="95" cy="56" r="8" fill="none" stroke="#FFFAD0" strokeWidth="2.5" />
        <text x="112" y="61" fontFamily="var(--font-display)" fontSize="15" fill="#FFFAD0">Tenkara</text>
        <rect x="78" y="78" width="36" height="27" rx="5" fill="#FFFAD0" />
        <path d="M78 91.5 H114 M90 78 V105 M102 78 V105" stroke="#050505" strokeOpacity="0.35" strokeWidth="1.2" />
        <g fill="none" stroke="#FFFAD0" strokeWidth="2.2" strokeLinecap="round" opacity="0.8">
          <path d="M246 80 q7 11 0 22" />
          <path d="M255 75 q11 16 0 32" />
          <path d="M264 70 q15 21 0 42" />
        </g>
        <text x="78" y="139" fontFamily="var(--font-mono)" fontWeight="700" fontSize="27" fill="#FFFAD0">
          ${spent.toLocaleString("en-US")}
        </text>
        <text x="78" y="160" fontFamily="var(--font-mono)" fontWeight="700" fontSize="11" letterSpacing="2" fill="#FFFAD0" opacity="0.85">BEN STERN</text>
        <text x="272" y="160" textAnchor="end" fontFamily="var(--font-mono)" fontSize="9" letterSpacing="1" fill="#FFFAD0" opacity="0.7">VALID: ONE DAY</text>
      </g>

      {/* the stamp */}
      <g transform="rotate(-12 262 132)">
        <g className="tk-stamp">
          <rect x="204" y="114" width="118" height="36" rx="5" fill="#050505" fillOpacity="0.55" stroke="#02FF06" strokeWidth="3" />
          <text x="263" y="139" textAnchor="middle" fontFamily="var(--font-mono)" fontWeight="700" fontSize="17" letterSpacing="2" fill="#02FF06">APPROVED</text>
        </g>
      </g>
    </svg>
  );
}

// Third place: the cloche comes off, the plate steams, the stars arrive one by one.
function FeastArt() {
  const id = useId().replace(/:/g, "");
  const star = (cx, cy, delay) => (
    <g key={cx} transform={`translate(${cx} ${cy})`}>
      <g className="tk-pop" style={{ animationDelay: `${delay}s` }} fill="#FF0202">
        {[0, 60, 120, 180, 240, 300].map((a) => (
          <circle key={a} cx={10 * Math.cos((a * Math.PI) / 180)} cy={10 * Math.sin((a * Math.PI) / 180)} r="7" />
        ))}
        <circle r="9" />
        <circle r="3" fill="#FFFAD0" />
      </g>
    </g>
  );
  return (
    <svg viewBox={ART_VIEWBOX} style={artSvg}>
      <defs>
        <linearGradient id={`${id}-dome`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="45%" stopColor="#C7CEFF" />
          <stop offset="100%" stopColor="#6E84FF" />
        </linearGradient>
      </defs>

      {/* Kept left of centre: the lifted cloche takes the top right. */}
      {star(112, 52, 1.7)}
      {star(166, 38, 2.1)}
      {star(220, 52, 2.5)}

      {/* fork and knife */}
      <g className="tk-pop" style={{ animationDelay: "0.3s" }} fill="none" stroke="#FFFAD0" strokeWidth="5" strokeLinecap="round">
        <path d="M52 226 V150 M40 118 V140 q0 12 12 12 q12 0 12 -12 V118 M52 118 V140" />
        <path d="M88 226 V118 q16 10 16 44 H88" fill="#FFFAD0" strokeLinejoin="round" />
      </g>

      {/* table, plate, the dish */}
      <path d="M20 232 H380" stroke="#FFFAD0" strokeOpacity="0.35" strokeWidth="2" />
      <ellipse cx="200" cy="216" rx="124" ry="15" fill="#FFFAD0" />
      <ellipse cx="200" cy="213" rx="92" ry="9" fill="#E6E2C0" />
      <path d="M146 212 Q152 170 200 168 Q250 170 254 212 Z" fill="#FF4800" />
      <path d="M160 204 Q176 180 200 178" fill="none" stroke="#FFFAD0" strokeOpacity="0.6" strokeWidth="4" strokeLinecap="round" />
      <circle cx="226" cy="196" r="6" fill="#02FF06" />
      <circle cx="212" cy="204" r="4" fill="#02FF06" />
      <g className="tk-pop" style={{ animationDelay: "1.5s" }}>
        <path d="M200 172 V134" stroke="#FFFAD0" strokeWidth="2.5" />
        <rect x="200" y="134" width="54" height="18" fill="#FF0202" />
        <text x="227" y="147" textAnchor="middle" fontFamily="var(--font-mono)" fontWeight="700" fontSize="10" letterSpacing="1" fill="#FFFAD0">ON BEN</text>
      </g>
      {[[168, 0], [186, 0.8], [150, 1.5]].map(([x, d]) => (
        <path key={x} className="tk-steam" style={{ animationDelay: `${1.4 + d}s` }} d={`M${x} 162 q-7 -10 0 -20 q7 -10 0 -20`} fill="none" stroke="#FFFAD0" strokeWidth="3" strokeLinecap="round" />
      ))}

      {/* the cloche, lifted off and held up to the right */}
      <g className="tk-cloche">
        <path d="M108 214 A92 86 0 0 1 292 214 Z" fill={`url(#${id}-dome)`} stroke="#FFFAD0" strokeWidth="2.5" strokeLinejoin="round" />
        <path d="M138 176 A66 62 0 0 1 176 142" fill="none" stroke="#FFFFFF" strokeOpacity="0.8" strokeWidth="5" strokeLinecap="round" />
        <circle cx="200" cy="122" r="10" fill="#C7CEFF" stroke="#FFFAD0" strokeWidth="2.5" />
      </g>
    </svg>
  );
}

function PrizeArt({ rank, height }) {
  const Art = rank === 1 ? TripArt : rank === 2 ? CardArt : FeastArt;
  return (
    <div aria-hidden="true" style={{ height, aspectRatio: "400 / 260", maxWidth: "100%", flexShrink: 0 }}>
      <Art />
    </div>
  );
}

const BIG_COUNT_MS = 2000; // how long each of 3, 2, 1 stays up
const DARK_BEAT_MS = 1300; // the held breath between "1" and the reveal

// While a full-screen moment is up, the page behind it can't scroll (and shows no scrollbar).
function useScrollLock() {
  useEffect(() => {
    const el = document.documentElement;
    const before = el.style.overflow;
    el.style.overflow = "hidden";
    return () => {
      el.style.overflow = before;
    };
  }, []);
}

/**
 * Takes over the whole screen: 3, 2, 1, a dark beat, then onComplete.
 * Runs once per mount, so the parent re-rendering can't restart the count.
 */
function BigCountdown({ label, color = "#FFFAD0", stepMs = BIG_COUNT_MS, onComplete }) {
  const [beat, setBeat] = useState(3); // 3, 2, 1, then 0 for the dark beat
  const done = useRef(onComplete);
  useScrollLock();

  useEffect(() => {
    done.current = onComplete;
  });

  useEffect(() => {
    const timers = [
      setTimeout(() => setBeat(2), stepMs),
      setTimeout(() => setBeat(1), stepMs * 2),
      setTimeout(() => setBeat(0), stepMs * 3),
      setTimeout(() => done.current(), stepMs * 3 + DARK_BEAT_MS),
    ];
    return () => timers.forEach(clearTimeout);
  }, [stepMs]);

  return (
    <div
      role="status"
      data-beat={beat}
      aria-label={beat ? `Revealing in ${beat}` : "Revealing now"}
      style={{ position: "fixed", inset: 0, zIndex: 9000, background: "#000", display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}
    >
      <div style={{ position: "absolute", top: "7vh", left: 0, right: 0, padding: "0 20px", textAlign: "center", fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: "clamp(14px, 2.2vw, 30px)", letterSpacing: "0.35em", color: "rgba(255,250,208,0.6)", textTransform: "uppercase" }}>
        {label}
      </div>
      {beat > 0 ? (
        <>
          <div key={`ring-${beat}`} className="tk-count-ring" style={{ borderColor: color, animationDuration: `${stepMs}ms` }} />
          <div
            key={beat}
            className="tk-count-num"
            style={{ fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: "min(64vh, 48vw)", lineHeight: 1, color, textShadow: `0 0 90px ${color}`, animationDuration: `${stepMs}ms` }}
          >
            {beat}
          </div>
        </>
      ) : (
        <div style={{ fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: "clamp(22px, 4vw, 54px)", letterSpacing: "0.6em", color: "rgba(255,250,208,0.55)", animation: "tkBlink 0.6s steps(1) infinite" }}>
          · · ·
        </div>
      )}
    </div>
  );
}

/** Full-screen moment for a prize place or last place, after its countdown. */
function PlaceSplash({ tag, name, color, score, prize, prizeRank, penalty, quote, onClose }) {
  useScrollLock();
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${tag}: ${name}`}
      style={{ position: "fixed", inset: 0, zIndex: 9000, background: `radial-gradient(ellipse at 50% 45%, ${color}26, #050505 70%)`, backgroundColor: "#050505", overflowY: "auto" }}
    >
      <div className="tk-flash" />
      <div className="tk-shake" style={{ minHeight: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: "clamp(8px, 2.2vh, 28px)", padding: "clamp(16px, 4vh, 48px) 24px", textAlign: "center" }}>
        <div style={{ fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: "clamp(14px, 2.4vw, 34px)", letterSpacing: "0.4em", color, textTransform: "uppercase" }}>
          {tag}
        </div>
        <div className="tk-prize-slam" style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: "clamp(64px, min(15vw, 26vh), 300px)", lineHeight: 0.95, letterSpacing: "-0.02em", color: "#FFFAD0", textShadow: `0 0 90px ${color}` }}>
          {name}
        </div>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: "clamp(13px, 1.6vw, 22px)", letterSpacing: "0.25em", color: "rgba(255,250,208,0.55)" }}>
          {score} / 25 PTS
        </div>
        {prize && (
          <div className="tk-fade-late" style={{ animationDelay: "0.9s", display: "flex", flexDirection: "column", alignItems: "center", gap: "clamp(4px, 1vh, 10px)" }}>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: "clamp(11px, 1.3vw, 16px)", letterSpacing: "0.4em", color: "rgba(255,250,208,0.5)", textTransform: "uppercase" }}>Wins</div>
            <PrizeArt rank={prizeRank} height="clamp(64px, 15vh, 170px)" />
            <div style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: "clamp(30px, min(6vw, 9vh), 88px)", lineHeight: 1, color: "#FFFAD0" }}>{prize.title}</div>
            <div style={{ fontFamily: "var(--font-mono)", fontSize: "clamp(11px, 1.3vw, 16px)", letterSpacing: "0.25em", color: "rgba(255,250,208,0.6)", textTransform: "uppercase" }}>{prize.cap}</div>
          </div>
        )}
        {quote && (
          <div className="tk-fade-late" style={{ animationDelay: "0.9s", fontFamily: "var(--font-display)", fontStyle: "italic", fontSize: "clamp(18px, 2.4vw, 34px)", color: "rgba(255,250,208,0.8)", maxWidth: 900 }}>
            {quote}
          </div>
        )}
        {penalty && (
          <div className="tk-fade-late" style={{ animationDelay: "1.8s", maxWidth: 1000, padding: "clamp(14px, 2.4vh, 28px) clamp(18px, 3vw, 44px)", border: "2px solid rgba(255,2,2,0.6)", background: "rgba(255,2,2,0.12)", borderRadius: 6 }}>
            <div style={{ fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: "clamp(11px, 1.3vw, 16px)", letterSpacing: "0.4em", color: "#FF0202", textTransform: "uppercase", marginBottom: 8 }}>{name} must eat</div>
            <div style={{ fontFamily: "var(--font-display)", fontSize: "clamp(24px, min(4.4vw, 7vh), 68px)", lineHeight: 1.15, color: "#FFFAD0" }}>{penalty}</div>
          </div>
        )}
        <button
          autoFocus
          onClick={onClose}
          className="tk-fade-late"
          style={{ animationDelay: "2.6s", marginTop: 8, background: "transparent", color: "rgba(255,250,208,0.75)", border: "1px solid rgba(255,250,208,0.35)", borderRadius: 4, padding: "12px 30px", fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 13, letterSpacing: 2, textTransform: "uppercase", cursor: "pointer" }}
        >
          Back to the board
        </button>
      </div>
    </div>
  );
}

/* ─── SYSTEM CELEBRATION (rising brand marks) ────────────────── */
function UnicornCelebration({ active }) {
  if (!active) return null;
  const palette = ["#0011FF", "#FFFAD0", "#2D4BFF", "#8FA0FF"];
  const marks = Array.from({ length: 22 }, (_, i) => ({
    kind: i % 3, // 0 square, 1 chevron, 2 ring
    color: palette[i % palette.length],
    left: Math.random() * 100,
    delay: Math.random() * 3,
    dur: 2.5 + Math.random() * 3,
    size: 10 + Math.random() * 16,
  }));
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        pointerEvents: "none",
        zIndex: 9998,
        overflow: "hidden",
      }}
    >
      {marks.map((m, i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: `${m.left}%`,
            bottom: -60,
            animation: `floatUp ${m.dur}s ease-out ${m.delay}s infinite`,
          }}
        >
          {m.kind === 1 ? (
            <span
              style={{
                fontFamily: "var(--font-mono)",
                fontSize: m.size,
                fontWeight: 700,
                color: m.color,
              }}
            >
              &gt;&gt;
            </span>
          ) : (
            <div
              style={{
                width: m.size,
                height: m.size,
                background: m.kind === 0 ? m.color : "transparent",
                border: m.kind === 2 ? `2px solid ${m.color}` : "none",
                borderRadius: m.kind === 2 ? "50%" : 0,
              }}
            />
          )}
        </div>
      ))}
    </div>
  );
}

/* ─── RAIN EFFECT (sad last-place reveal) ────────────────────── */
function SadRain({ active }) {
  if (!active) return null;
  const drops = Array.from({ length: 40 }, (_, i) => ({
    left: Math.random() * 100,
    delay: Math.random() * 2,
    dur: 0.5 + Math.random() * 1,
  }));
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        pointerEvents: "none",
        zIndex: 9997,
        overflow: "hidden",
      }}
    >
      {drops.map((d, i) => (
        <div
          key={i}
          style={{
            position: "absolute",
            left: `${d.left}%`,
            top: -20,
            width: 1,
            height: 18,
            background: "rgba(143,160,255,0.5)",
            opacity: 0.4,
            animation: `floatUp ${d.dur}s linear ${d.delay}s infinite reverse`,
          }}
        />
      ))}
    </div>
  );
}

/* ─── BACKGROUND ─────────────────────────────────────────────── */
// Fixed positions so the embers don't jump around on every render.
const EMBERS = [
  { left: 6, delay: 0, dur: 9, size: 4 },
  { left: 14, delay: 3.5, dur: 11, size: 3 },
  { left: 23, delay: 1.2, dur: 8, size: 5 },
  { left: 31, delay: 6, dur: 12, size: 3 },
  { left: 42, delay: 2.4, dur: 10, size: 4 },
  { left: 51, delay: 7.5, dur: 9, size: 3 },
  { left: 60, delay: 0.8, dur: 11, size: 5 },
  { left: 69, delay: 4.6, dur: 8, size: 3 },
  { left: 77, delay: 2, dur: 12, size: 4 },
  { left: 86, delay: 5.4, dur: 10, size: 3 },
  { left: 94, delay: 1.6, dur: 9, size: 4 },
];

function StarBg() {
  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        overflow: "hidden",
        zIndex: 0,
        pointerEvents: "none",
      }}
    >
      <div className="tk-grid" />
      <div className="tk-halftone" />
      {/* Something is burning downstairs */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: "42vh",
          background: "radial-gradient(ellipse 85% 100% at 50% 100%, rgba(255,2,2,0.2), rgba(255,72,0,0.06) 45%, transparent 72%)",
        }}
      />
      {EMBERS.map((e, i) => (
        <div
          key={i}
          className="tk-ember"
          style={{
            left: `${e.left}%`,
            width: e.size,
            height: e.size,
            animationDuration: `${e.dur}s`,
            animationDelay: `${e.delay}s`,
            background: i % 3 === 0 ? "#FF4800" : "#FF0202",
          }}
        />
      ))}
      {/* Oversized chevron motif, right edge */}
      <div
        style={{
          position: "absolute",
          top: "50%",
          right: -40,
          transform: "translateY(-50%)",
          fontFamily: "var(--font-mono)",
          fontWeight: 700,
          fontSize: 220,
          lineHeight: 0.8,
          color: "rgba(0,17,255,0.06)",
          letterSpacing: -20,
          userSelect: "none",
        }}
      >
        &gt;&gt;
      </div>
      {/* Vertical watermark, left edge */}
      <div
        className="tk-hide-narrow"
        style={{
          position: "absolute",
          top: "50%",
          left: -10,
          transform: "translateY(-50%) rotate(180deg)",
          writingMode: "vertical-rl",
          fontFamily: "var(--font-mono)",
          fontSize: 12,
          letterSpacing: 8,
          color: "rgba(255,250,208,0.12)",
          textTransform: "uppercase",
          userSelect: "none",
        }}
      >
        Dept. of Mischief — No Refunds — No Appeals
      </div>
      <div
        className="tk-hide-narrow"
        style={{
          position: "absolute",
          bottom: 14,
          left: 16,
          fontFamily: "var(--font-mono)",
          fontSize: 10,
          letterSpacing: 1.5,
          color: "rgba(255,250,208,0.28)",
        }}
      >
        EVERY VALUE HAS INTENT — MOSTLY BAD INTENT
      </div>
      {/* Crop marks */}
      <div style={{ position: "absolute", top: 12, left: 12, width: 14, height: 14, borderLeft: "1px solid rgba(255,250,208,0.25)", borderTop: "1px solid rgba(255,250,208,0.25)" }} />
      <div style={{ position: "absolute", bottom: 12, right: 12, width: 14, height: 14, borderRight: "1px solid rgba(255,250,208,0.25)", borderBottom: "1px solid rgba(255,250,208,0.25)" }} />
    </div>
  );
}

/* ─── SHOW TITLE ─────────────────────────────────────────────── */
function Horns() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 120 44"
      style={{ position: "absolute", left: "50%", top: "-0.13em", width: "0.92em", transform: "translateX(-50%)", overflow: "visible" }}
    >
      <path d="M22 42 C6 34 2 16 10 2 C14 18 24 26 40 30 Z" fill="#FF0202" />
      <path d="M98 42 C114 34 118 16 110 2 C106 18 96 26 80 30 Z" fill="#FF0202" />
    </svg>
  );
}

function ShowTitle({ big = false }) {
  return (
    <div style={{ textAlign: "center" }}>
      <div
        style={{
          fontFamily: "var(--font-display)",
          fontWeight: 500,
          color: "#FFFAD0",
          lineHeight: 0.95,
          letterSpacing: "-1px",
          fontSize: big ? "clamp(44px, 9vw, 108px)" : "clamp(34px, 7vw, 68px)",
          paddingTop: "0.3em",
        }}
      >
        <div>
          <span style={{ position: "relative", display: "inline-block" }}>
            <Horns />T
          </span>
          enkara's <em style={{ color: "#FF0202" }}>2nd</em> Annual
        </div>
        <div>Talent Show</div>
      </div>
      <div
        style={{
          display: "inline-flex",
          alignItems: "stretch",
          marginTop: big ? 22 : 14,
          transform: "rotate(-2.5deg)",
          fontFamily: "var(--font-mono)",
          fontWeight: 700,
          fontSize: big ? "clamp(15px, 2.4vw, 24px)" : "clamp(12px, 2vw, 16px)",
          textTransform: "uppercase",
          boxShadow: "0 8px 32px rgba(0,17,255,0.4)",
        }}
      >
        <div style={{ background: "#0011FF", color: "#FFFAD0", padding: "0.35em 0.7em 0.35em 1em", letterSpacing: "0.35em" }}>
          Programathon
        </div>
        <div style={{ background: "#FFFAD0", color: "#050505", padding: "0.35em 0.6em" }}>
          <span className="tk-wobble" style={{ display: "inline-block" }}>😈</span>
        </div>
      </div>
    </div>
  );
}

/* ─── TENKARA LOGO (infinity / knot mark + wordmark) ─────────── */
function TenkaraLogo({ size = 28, showWordmark = true, color = "#FFFAD0" }) {
  return (
    <div style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
      <svg
        width={size * 1.7}
        height={size}
        viewBox="0 0 100 60"
        fill="none"
        style={{ display: "block" }}
      >
        <circle cx="34" cy="30" r="20" stroke="#0011FF" strokeWidth="9" />
        <circle cx="66" cy="30" r="20" stroke={color} strokeWidth="9" />
      </svg>
      {showWordmark && (
        <span
          style={{
            fontFamily: "var(--font-display)",
            fontSize: size * 0.92,
            fontWeight: 500,
            color,
            letterSpacing: "-0.5px",
          }}
        >
          Tenkara
        </span>
      )}
    </div>
  );
}

/* ─── Small technical mono tag, Tenkara-style ────────────────── */
function TechTag({ children, color = "#0011FF" }) {
  return (
    <span
      style={{
        fontFamily: "var(--font-mono)",
        fontSize: 10,
        letterSpacing: 2,
        textTransform: "uppercase",
        color,
        border: `1px solid ${color}`,
        borderRadius: 3,
        padding: "3px 8px",
        display: "inline-block",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </span>
  );
}

/* ─── LOCK SCREEN (confidential voting) ──────────────────────── */
function LockScreen({ voterName, onUnlock, onCancel }) {
  const [code, setCode] = useState("");
  const [wrong, setWrong] = useState(false);
  const firstName = voterName.split(" ")[0];
  const tryUnlock = () => {
    if (code.trim().toLowerCase() === firstName.toLowerCase()) onUnlock();
    else setWrong(true);
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        background: "rgba(0,0,0,0.94)",
        backdropFilter: "blur(20px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
        gap: 20,
        padding: 24,
      }}
    >
      <TenkaraLogo size={28} />
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 3, color: "#FF0202" }}>IDENTITY CHECK — NO IMPOSTORS</span>
      <h2 style={{ color: "#FFFAD0", fontWeight: 500, fontSize: 30, fontFamily: "var(--font-display)", textAlign: "center" }}>
        Are you really {firstName}?
      </h2>
      <p style={{ color: "rgba(255,250,208,0.6)", fontSize: 15, textAlign: "center", maxWidth: 360, lineHeight: 1.5 }}>
        Your votes are private, so be honest. Brutally, if needed.
        <br />
        Type your <strong style={{ color: "#FFFAD0" }}>first name</strong> to confirm it's you.
      </p>
      <input
        autoFocus
        value={code}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        enterKeyHint="go"
        onChange={(e) => {
          setCode(e.target.value);
          setWrong(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") tryUnlock();
        }}
        placeholder="Your first name…"
        style={{
          background: "rgba(255,255,255,0.08)",
          border: `2px solid ${wrong ? "#FF0202" : "rgba(255,250,208,0.25)"}`,
          borderRadius: 6,
          padding: "14px 20px",
          color: "#fff",
          fontFamily: "var(--font-body)",
          fontSize: 18,
          textAlign: "center",
          width: "min(280px, 100%)",
          outline: "none",
        }}
      />
      {wrong && (
        <div role="alert" style={{ color: "#FF0202", fontFamily: "var(--font-mono)", fontSize: 12, letterSpacing: 1, textAlign: "center" }}>
          That doesn't match. Type exactly: {firstName}
        </div>
      )}
      <button
        onClick={tryUnlock}
        style={{
          background: "#0011FF",
          color: "#FFFAD0",
          border: "1px solid rgba(255,250,208,0.25)",
          borderRadius: 4,
          padding: "14px 40px",
          fontWeight: 700,
          fontSize: 15,
          letterSpacing: 1,
          textTransform: "uppercase",
          cursor: "pointer",
          fontFamily: "var(--font-mono)",
        }}
      >
        Unlock &amp; Vote
      </button>
      <button
        onClick={onCancel}
        style={{ background: "none", border: "none", color: "rgba(255,250,208,0.5)", fontFamily: "var(--font-mono)", fontSize: 12, letterSpacing: 1, textTransform: "uppercase", cursor: "pointer", padding: 8 }}
      >
        Not {firstName}? Go back
      </button>
    </div>
  );
}

/* ─── SCRATCH CARD ───────────────────────────────────────────── */
const FOILS = {
  gold: { c1: "#b8860b", c2: "#ffd700", c3: "#daa520", ink: "rgba(50,34,0,0.8)" },
  silver: { c1: "#708090", c2: "#d4d4d4", c3: "#a9a9a9", ink: "rgba(20,24,30,0.8)" },
  bronze: { c1: "#8b4513", c2: "#cd7f32", c3: "#a0522d", ink: "rgba(40,16,0,0.8)" },
  blue: { c1: "#000a99", c2: "#2D4BFF", c3: "#0011FF", ink: "rgba(255,250,208,0.85)" },
  red: { c1: "#4a0000", c2: "#e00000", c3: "#8f0000", ink: "rgba(255,250,208,0.9)" },
};

const SCRATCH_DONE_AT = 0.45;

/**
 * A foil strip the host rubs off with a mouse or finger. Once enough of it
 * is gone (about two good swipes) the rest clears and onComplete fires, once.
 */
function ScratchCard({ width, height, onComplete, label, color = "gold", disabled = false, big = false, doneAt = SCRATCH_DONE_AT, under }) {
  const canvasRef = useRef(null);
  const drawing = useRef(false);
  const last = useRef(null);
  const doneRef = useRef(false);
  const live = useRef({ onComplete, disabled, doneAt });
  // The big version is a stage piece: text, speckle and brush scale with it.
  const k = big ? height / 100 : 1;

  useEffect(() => {
    live.current = { onComplete, disabled, doneAt };
  });

  // Paint the foil once. It used to repaint whenever the page re-rendered,
  // which wiped a half-scratched card under the host's cursor.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const pal = FOILS[color] || FOILS.gold;
    const ctx = canvas.getContext("2d");
    canvas.width = width;
    canvas.height = height;
    doneRef.current = false;

    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, pal.c1);
    grad.addColorStop(0.3, pal.c2);
    grad.addColorStop(0.5, pal.c3);
    grad.addColorStop(0.7, pal.c2);
    grad.addColorStop(1, pal.c1);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Speckle, laid out from the index so it is the same on every paint.
    for (let i = 0; i < 80 * k; i++) {
      const x = ((i * 0.7548776662) % 1) * width;
      const y = ((i * 0.569840291) % 1) * height;
      ctx.beginPath();
      ctx.arc(x, y, (1 + (i % 3)) * Math.sqrt(k), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${0.12 + (i % 5) * 0.06})`;
      ctx.fill();
    }

    ctx.fillStyle = pal.ink;
    ctx.textAlign = "center";
    ctx.font = `bold ${24 * k}px "Space Mono", monospace`;
    ctx.fillText(label, width / 2, height / 2 + 2 * k);
    ctx.font = `bold ${12 * k}px "Space Mono", monospace`;
    ctx.fillText("SCRATCH TO REVEAL  >>>>>>>", width / 2, height / 2 + 26 * k);

    ctx.strokeStyle = "rgba(255,255,255,0.2)";
    ctx.lineWidth = Math.sqrt(k);
    ctx.setLineDash([8 * k, 8 * k]);
    ctx.strokeRect(10 * k, 10 * k, width - 20 * k, height - 20 * k);
    ctx.setLineDash([]);
  }, [width, height, color, label, k]);

  const rub = (x, y) => {
    const ctx = canvasRef.current.getContext("2d");
    const r = 26 * k;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, "rgba(0,0,0,1)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  };

  const scratch = (e) => {
    const canvas = canvasRef.current;
    if (!canvas || doneRef.current || live.current.disabled) return;
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * width;
    const y = ((e.clientY - rect.top) / rect.height) * height;
    const ctx = canvas.getContext("2d");
    ctx.globalCompositeOperation = "destination-out";
    // Fill in between samples so a fast swipe leaves a line, not dots.
    const from = last.current || { x, y };
    const steps = Math.max(1, Math.ceil(Math.hypot(x - from.x, y - from.y) / (14 * k)));
    for (let i = 1; i <= steps; i++) {
      rub(from.x + ((x - from.x) * i) / steps, from.y + ((y - from.y) * i) / steps);
    }
    ctx.globalCompositeOperation = "source-over";
    last.current = { x, y };

    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let cleared = 0;
    // The brush has a soft edge, so "mostly see-through" counts as scratched.
    for (let i = 3; i < data.length; i += 16) {
      if (data[i] < 128) cleared++;
    }
    if (cleared / (data.length / 16) > live.current.doneAt) {
      doneRef.current = true;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      live.current.onComplete();
    }
  };

  const stop = () => {
    drawing.current = false;
    last.current = null;
  };

  return (
    <div style={{ position: "relative", width: "100%", ...(big ? { aspectRatio: `${width} / ${height}` } : { height }), overflow: "hidden", background: "rgba(0,0,0,0.5)" }}>
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: "var(--font-mono)", fontSize: 12, letterSpacing: 4, color: "rgba(255,250,208,0.35)", textTransform: "uppercase" }}>
        {under || "Keep scratching…"}
      </div>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Sealed card: ${label}. Scratch to reveal.`}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", cursor: disabled ? "not-allowed" : "crosshair", touchAction: "none", opacity: disabled ? 0.45 : 1, transition: "opacity 0.3s" }}
        onPointerDown={(e) => {
          if (live.current.disabled) return;
          drawing.current = true;
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch { /* capture is a nicety: scratching works without it */ }
          scratch(e);
        }}
        onPointerMove={(e) => {
          if (drawing.current) scratch(e);
        }}
        onPointerUp={stop}
        onPointerCancel={stop}
      />
    </div>
  );
}

const CARD_COUNT_MS = 1300; // per number, for the places without a prize or a penalty

/** The 3, 2, 1 that plays inside a results card between the scratch and the name. */
function CardCountdown({ stepMs, color, onComplete }) {
  const [num, setNum] = useState(3);
  const done = useRef(onComplete);

  useEffect(() => {
    done.current = onComplete;
  });

  useEffect(() => {
    const timers = [
      setTimeout(() => setNum(2), stepMs),
      setTimeout(() => setNum(1), stepMs * 2),
      setTimeout(() => done.current(), stepMs * 3),
    ];
    return () => timers.forEach(clearTimeout);
  }, [stepMs]);

  return (
    <div role="status" aria-label={`Revealing in ${num}`} style={{ height: 150, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.35)" }}>
      <div key={num} style={{ fontFamily: "var(--font-mono)", fontSize: 110, fontWeight: 700, lineHeight: 1, color, animation: "bounceIn 0.45s ease", textShadow: `0 0 40px ${color}` }}>
        {num}
      </div>
    </div>
  );
}

/** Host types in a penalty that wasn't on file when last place is revealed. */
function PenaltyInput({ name, onSave }) {
  const [text, setText] = useState("");
  const save = () => {
    if (text.trim()) onSave(text.trim());
  };
  return (
    <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
        }}
        placeholder={`No penalty on file for ${name}. Type one…`}
        style={{ flex: "1 1 220px", background: "rgba(255,2,2,0.08)", border: "1px solid rgba(255,2,2,0.4)", borderRadius: 4, padding: "10px 12px", color: "#FFFAD0", fontFamily: "inherit", fontSize: 14, outline: "none" }}
      />
      <button
        onClick={save}
        style={{ background: "#FF0202", color: "#fff", border: "none", borderRadius: 4, padding: "10px 18px", fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: 12, letterSpacing: 1, textTransform: "uppercase", cursor: "pointer" }}
      >
        Serve it
      </button>
    </div>
  );
}

/* ─── SPIN WHEEL ─────────────────────────────────────────────── */
// `first` are already placed at the front of the order; the wheel picks from `names`.
function SpinWheel({ names, first = [], onComplete }) {
  const canvasRef = useRef(null);
  const [orderedNames, setOrderedNames] = useState(first);
  const [remaining, setRemaining] = useState(names);
  const [spinning, setSpinning] = useState(false);
  const [currentAngle, setCurrentAngle] = useState(0);
  const [selectedName, setSelectedName] = useState(null);
  const [done, setDone] = useState(false);
  const angleRef = useRef(0);
  const animRef = useRef(null);

  const colors = [
    "#8FA0FF", "#FFFAD0", "#6E84FF", "#C7CEFF", "#5B73FF",
    "#E6E2C0", "#A8B4FF", "#7C8FFF", "#9AA8FF", "#B9C2FF",
    "#6478F5", "#D6DBFF", "#8294FF", "#EFEAC4", "#7184FF",
    "#AEB9FF", "#5F77F5", "#CDD4FF", "#9DABFF", "#7E91FF",
  ];

  useEffect(() => {
    if (remaining.length > 0 && !spinning && !selectedName) {
      const timer = setTimeout(() => spinOnce(), orderedNames.length === first.length ? 500 : 1200);
      return () => clearTimeout(timer);
    }
    if (remaining.length === 0 && !spinning && !done) {
      setDone(true);
      setTimeout(() => onComplete(orderedNames), 1500);
    }
  }, [remaining, spinning, selectedName, orderedNames, done]);

  function drawWheel(ctx, w, h, items, angle) {
    const cx = w / 2, cy = h / 2, r = Math.min(cx, cy) - 20;
    ctx.clearRect(0, 0, w, h);

    if (items.length === 0) return;
    const sliceAngle = (2 * Math.PI) / items.length;

    items.forEach((name, i) => {
      const start = angle + i * sliceAngle;
      const end = start + sliceAngle;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, start, end);
      ctx.closePath();
      ctx.fillStyle = colors[i % colors.length];
      ctx.fill();
      ctx.strokeStyle = "rgba(0,0,0,0.3)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(start + sliceAngle / 2);
      ctx.textAlign = "right";
      ctx.fillStyle = "#000";
      ctx.font = `bold ${Math.min(16, 200 / items.length)}px "Space Mono", monospace`;
      ctx.fillText(name, r - 14, 5);
      ctx.restore();
    });

    // pointer
    ctx.beginPath();
    ctx.moveTo(cx + r + 5, cy);
    ctx.lineTo(cx + r + 25, cy - 12);
    ctx.lineTo(cx + r + 25, cy + 12);
    ctx.closePath();
    ctx.fillStyle = "#0011FF";
    ctx.fill();
    ctx.strokeStyle = "#FFFAD0";
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function spinOnce() {
    if (remaining.length === 0) return;
    setSpinning(true);
    setSelectedName(null);

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width, h = canvas.height;

    const totalSpins = 3 + Math.random() * 3;
    const targetAngle = angleRef.current + totalSpins * 2 * Math.PI + Math.random() * 2 * Math.PI;
    const duration = 2500 + Math.random() * 1000;
    const startTime = Date.now();
    const startAngle = angleRef.current;

    function animate() {
      const elapsed = Date.now() - startTime;
      const t = Math.min(elapsed / duration, 1);
      const ease = 1 - Math.pow(1 - t, 3);
      const angle = startAngle + (targetAngle - startAngle) * ease;
      angleRef.current = angle;

      drawWheel(ctx, w, h, remaining, angle);

      if (t < 1) {
        animRef.current = requestAnimationFrame(animate);
      } else {
        const sliceAngle = (2 * Math.PI) / remaining.length;
        const normalizedAngle = ((angle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const pointerAngle = (2 * Math.PI - normalizedAngle) % (2 * Math.PI);
        const idx = Math.floor(pointerAngle / sliceAngle) % remaining.length;
        const picked = remaining[idx];

        setSelectedName(picked);
        setSpinning(false);

        setTimeout(() => {
          setOrderedNames((prev) => [...prev, picked]);
          setRemaining((prev) => prev.filter((n) => n !== picked));
          setSelectedName(null);
        }, 800);
      }
    }
    animate();
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = 500;
    canvas.height = 500;
    const ctx = canvas.getContext("2d");
    drawWheel(ctx, 500, 500, remaining, angleRef.current);
  }, [remaining]);

  useEffect(() => {
    return () => { if (animRef.current) cancelAnimationFrame(animRef.current); };
  }, []);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 24 }}>
      <canvas
        ref={canvasRef}
        style={{ width: 400, height: 400, borderRadius: "50%", boxShadow: "0 0 60px rgba(255,230,109,0.3)" }}
      />

      {selectedName && (
        <div style={{
          fontSize: 28, fontWeight: 900, color: "#FFE66D",
          animation: "slideInUp 0.4s ease", textAlign: "center",
        }}>
          #{orderedNames.length + 1}: {selectedName}
        </div>
      )}

      {orderedNames.length > 0 && (
        <div style={{
          display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center", maxWidth: 500,
        }}>
          {orderedNames.map((n, i) => (
            <div key={n} style={{
              background: "rgba(255,255,255,0.08)", border: "1px solid rgba(255,255,255,0.15)",
              borderRadius: 10, padding: "6px 12px", fontSize: 13, color: "#fff",
            }}>
              <strong style={{ color: "#FFE66D" }}>#{i + 1}</strong> {n}
            </div>
          ))}
        </div>
      )}

      {done && (
        <div style={{ fontSize: 20, fontWeight: 900, color: "#4ECDC4", animation: "slideInUp 0.5s ease" }}>
          Order locked in! Starting voting...
        </div>
      )}
    </div>
  );
}

/* ─── TIMER + RAISED HANDS ───────────────────────────────────── */
function loadTimerCfg() {
  try {
    return normalizeTimerCfg(JSON.parse(localStorage.getItem(TIMER_CFG_KEY) || "null"));
  } catch {
    return { ...DEFAULT_TIMER_CFG };
  }
}

const liveBtn = (bg = "rgba(255,250,208,0.08)", color = "#FFFAD0") => ({
  background: bg,
  color,
  border: "1px solid rgba(255,250,208,0.2)",
  borderRadius: 4,
  padding: "9px 14px",
  fontFamily: "var(--font-mono)",
  fontWeight: 700,
  fontSize: 12,
  letterSpacing: 1,
  textTransform: "uppercase",
  cursor: "pointer",
});

function DurationStepper({ label, ms, onChange }) {
  const step = { ...liveBtn(), padding: "4px 11px", fontSize: 15, lineHeight: 1 };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 1, color: "rgba(255,250,208,0.55)", textTransform: "uppercase", minWidth: 42 }}>
        {label}
      </span>
      <button type="button" aria-label={`Shorten ${label} by 15 seconds`} style={step} onClick={() => onChange(clampDuration(ms - TIMER_STEP_MS))}>−</button>
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 15, fontWeight: 700, color: "#FFFAD0", minWidth: 44, textAlign: "center" }}>
        {formatClock(ms)}
      </span>
      <button type="button" aria-label={`Lengthen ${label} by 15 seconds`} style={step} onClick={() => onChange(clampDuration(ms + TIMER_STEP_MS))}>+</button>
    </div>
  );
}

/**
 * Countdown clock and question queue for the current presenter. The host gets
 * the controls; everyone else sees the same clock and can raise a hand.
 */
function LivePanel({ live, cfg, isHost, online, me, canRaise, handUp, onAction, onToggleHand, onCfg }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  const timed = live.stage === "pitch" || live.stage === "qa";
  const left = remainingAt(live, Math.max(now, live.at || 0));
  const timeUp = timed && left <= 0;
  const paused = timed && !live.running && left > 0;
  const low = timed && left > 0 && left <= 30000;
  const shown = live.stage === "idle" ? cfg.pitchMs : timed ? left : 0;
  const total = live.stage === "qa" ? cfg.qaMs : cfg.pitchMs;
  const fill = live.stage === "idle" ? 100 : timed ? Math.min(100, (left / total) * 100) : 0;
  const stale = isHost ? !online : !online || !live.heardAt || now - live.heardAt > 8000;

  const stageLabel =
    live.stage === "idle" ? "Pitch · Not started"
    : live.stage === "pitch" ? (timeUp ? "Pitch · Time's up" : paused ? "Pitch · Paused" : "Pitch")
    : live.stage === "qa" ? (timeUp ? "Q&A · Time's up" : paused ? "Q&A · Paused" : "Q&A")
    : "Q&A closed";
  const accent = timeUp ? "#FF0202" : low ? "#FF4800" : live.stage === "qa" ? "#02FF06" : "#FFFAD0";

  const myPlace = live.hands.findIndex((h) => h.name === me);
  const amSpeaker = live.speaker != null && live.speaker === me;
  const act = (type, extra) => onAction({ type, ...extra });

  return (
    <div
      style={{
        background: timeUp ? "rgba(255,2,2,0.08)" : "rgba(255,250,208,0.04)",
        border: `1px solid ${timeUp ? "rgba(255,2,2,0.6)" : "rgba(0,17,255,0.45)"}`,
        borderRadius: 6,
        padding: 18,
        marginBottom: 20,
        display: "flex",
        flexWrap: "wrap",
        gap: 22,
        textAlign: "left",
      }}
    >
      {/* Clock */}
      <div style={{ flex: "1 1 260px", minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", color: accent }}>
            {stageLabel}
          </span>
          {stale && (
            <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: 1, textTransform: "uppercase", color: "#FF4800" }}>
              {isHost ? "Offline — reconnecting" : "Reconnecting…"}
            </span>
          )}
        </div>
        <div
          role="timer"
          style={{
            fontFamily: "var(--font-mono)",
            fontWeight: 700,
            fontSize: 64,
            lineHeight: 1,
            color: accent,
            opacity: live.stage === "idle" || live.stage === "done" ? 0.45 : 1,
            animation: timeUp ? "tkBlink 1s steps(1) infinite" : "none",
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {formatClock(shown)}
        </div>
        <div style={{ height: 6, background: "rgba(255,255,255,0.08)", marginTop: 10, overflow: "hidden" }}>
          <div style={{ width: `${fill}%`, height: "100%", background: accent, transition: "width 0.25s linear" }} />
        </div>

        {isHost && (
          <div style={{ marginTop: 14 }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {live.stage === "idle" && (
                <>
                  <button type="button" style={liveBtn("#0011FF")} onClick={() => act("startPitch")}>Start pitch</button>
                  <button type="button" style={liveBtn()} onClick={() => act("startQa")}>Skip to Q&amp;A</button>
                </>
              )}
              {timed && (
                <>
                  {live.running && !timeUp && (
                    <button type="button" style={liveBtn()} onClick={() => act("pause")}>Pause</button>
                  )}
                  {paused && (
                    <button type="button" style={liveBtn("#0011FF")} onClick={() => act("resume")}>Resume</button>
                  )}
                  <button type="button" style={liveBtn()} onClick={() => act("addTime", { ms: ADD_TIME_MS })}>+30s</button>
                  {live.stage === "pitch" ? (
                    <button type="button" style={liveBtn(timeUp ? "#0011FF" : undefined)} onClick={() => act("startQa")}>Start Q&amp;A</button>
                  ) : (
                    <button type="button" style={liveBtn(timeUp ? "#0011FF" : undefined)} onClick={() => act("end")}>End Q&amp;A</button>
                  )}
                </>
              )}
              {live.stage === "done" && (
                <button type="button" style={liveBtn()} onClick={() => act("startQa")}>Reopen Q&amp;A</button>
              )}
              {live.stage !== "idle" && (
                <button type="button" style={liveBtn("transparent", "rgba(255,250,208,0.55)")} onClick={() => act("reset")}>Reset clock</button>
              )}
            </div>
            {live.stage === "idle" && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 22px", marginTop: 12 }}>
                <DurationStepper label="Pitch" ms={cfg.pitchMs} onChange={(ms) => onCfg({ pitchMs: ms })} />
                <DurationStepper label="Q&A" ms={cfg.qaMs} onChange={(ms) => onCfg({ qaMs: ms })} />
              </div>
            )}
          </div>
        )}
        {!isHost && live.stage === "idle" && (
          <div style={{ marginTop: 10, fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 1, color: "rgba(255,250,208,0.4)", textTransform: "uppercase" }}>
            {formatClock(cfg.pitchMs)} pitch, then up to {formatClock(cfg.qaMs)} of Q&amp;A
          </div>
        )}
      </div>

      {/* Question queue */}
      <div style={{ flex: "1 1 240px", minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 }}>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", color: "#8FA0FF" }}>
            Questions · {live.hands.length} waiting
          </span>
          {isHost && (live.hands.length > 0 || live.speaker) && (
            <button type="button" style={{ ...liveBtn("transparent", "rgba(255,250,208,0.55)"), padding: "4px 9px", fontSize: 10 }} onClick={() => act("clearHands")}>Clear</button>
          )}
        </div>

        {live.speaker && (
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, background: "#0011FF", padding: "9px 12px", borderRadius: 4, marginBottom: 8 }}>
            <span style={{ color: "#FFFAD0", fontWeight: 700, fontSize: 14, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: 1, opacity: 0.75, marginRight: 8 }}>ASKING NOW</span>
              {live.speaker}
            </span>
            {isHost && (
              <button type="button" style={{ ...liveBtn("#FFFAD0", "#050505"), padding: "5px 10px", fontSize: 11 }} onClick={() => act("clearSpeaker")}>Done</button>
            )}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 190, overflowY: "auto" }}>
          {live.hands.map((h, i) => (
            <div key={h.name} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", borderRadius: 4, background: h.name === me ? "rgba(0,17,255,0.18)" : "rgba(255,255,255,0.04)", border: "1px solid rgba(255,250,208,0.1)" }}>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700, color: "#8FA0FF", width: 22 }}>{i + 1}</span>
              <span style={{ flex: 1, minWidth: 0, color: "#FFFAD0", fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.name}</span>
              {isHost && (
                <>
                  <button type="button" style={{ ...liveBtn("#0011FF"), padding: "5px 12px", fontSize: 11 }} onClick={() => act("call", { name: h.name })}>Call</button>
                  <button type="button" aria-label={`Remove ${h.name} from the queue`} style={{ ...liveBtn("transparent", "rgba(255,250,208,0.55)"), padding: "5px 9px", fontSize: 11 }} onClick={() => act("handDown", { name: h.name })}>×</button>
                </>
              )}
            </div>
          ))}
          {live.hands.length === 0 && !live.speaker && (
            <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 1, color: "rgba(255,250,208,0.3)", textTransform: "uppercase", padding: "6px 0" }}>
              No hands raised
            </div>
          )}
        </div>

        {canRaise && (
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              onClick={onToggleHand}
              style={{ ...liveBtn(handUp ? "#FFFAD0" : "#0011FF", handUp ? "#050505" : "#FFFAD0"), width: "100%", padding: "12px 14px", fontSize: 13 }}
            >
              {handUp ? "Lower hand" : "Raise hand to ask a question"}
            </button>
            {(amSpeaker || myPlace >= 0) && (
              <div style={{ marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 1, textTransform: "uppercase", color: amSpeaker ? "#02FF06" : "#8FA0FF" }}>
                {amSpeaker ? "You're up — ask your question" : `You're number ${myPlace + 1} in line`}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/* ─── PARTICIPATION TROPHY SHIRT ─────────────────────────────── */
const SHIRT_IMAGES = [
  { side: "Front", src: "/images/shirt-front.png", alt: "Front of the shirt: Participation Trophy Winner" },
  { side: "Back", src: "/images/shirt-back.png", alt: "Back of the shirt: I lost the Tenkara Hackathon, but everyone's a winner" },
];

function ShirtReveal() {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: 16 }}>
      {SHIRT_IMAGES.map((img, i) => (
        <figure key={img.side} style={{ margin: 0, animation: `bounceIn 0.8s ease ${i * 0.7}s backwards` }}>
          <img
            src={img.src}
            alt={img.alt}
            style={{ display: "block", width: "100%", aspectRatio: "1 / 1", objectFit: "contain", background: "#fff", borderRadius: 6, border: "1px solid rgba(255,250,208,0.25)" }}
          />
          <figcaption style={{ marginTop: 8, fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 700, letterSpacing: 3, color: "rgba(255,250,208,0.55)", textTransform: "uppercase" }}>
            {img.side}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

/* ═══════════════════════════════════════════════════════════════
   MAIN APP — Round-based: one candidate at a time, everyone votes together
═══════════════════════════════════════════════════════════════ */
export default function VibeShowdown() {
  const [phase, setPhase] = useState("loading");
  // The host's edits to the list and the penalties survive a refresh.
  const [people, setPeople] = useState(loadPeople);
  const [addName, setAddName] = useState("");
  const [addError, setAddError] = useState("");
  const [penalties, setPenalties] = useState(loadPenalties);
  const [editingPenalty, setEditingPenalty] = useState(null);
  const [penaltyDraft, setPenaltyDraft] = useState("");
  const [sessionId, setSessionId] = useState(null);
  const [isCeo, setIsCeo] = useState(false);

  const [voterOrder, setVoterOrder] = useState([]);
  const [presentationOrder, setPresentationOrder] = useState([]);

  const [sessionLocked, setSessionLocked] = useState(false);

  const [activeVoter, setActiveVoter] = useState(null);
  const [doneVoters, setDoneVoters] = useState(new Set());
  const [claimedVoters, setClaimedVoters] = useState(new Set());
  const [showLock, setShowLock] = useState(false);
  const [pendingVoter, setPendingVoter] = useState(null);

  // Round-based voting
  const [currentRound, setCurrentRound] = useState(0);
  const [roundScores, setRoundScores] = useState({});
  const [myVoteSubmitted, setMyVoteSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [voteError, setVoteError] = useState(null);
  const [roundVotedNames, setRoundVotedNames] = useState(new Set());

  const [results, setResults] = useState([]);
  const [revealed, setRevealed] = useState([]);
  const [countingIdx, setCountingIdx] = useState(-1); // the results card showing its 3, 2, 1
  const [tallying, setTallying] = useState(false);
  const tallyingRef = useRef(false);
  const [allRevealed, setAllRevealed] = useState(false);
  // 1 button, 2 countdown, 3 shown — for 3rd place; 3-5 for 2nd; 5-7 for 1st;
  // then 7 teaser, 8 countdown, 9 shown for the everyone-else surprise.
  const [prizeStep, setPrizeStep] = useState(0); // index into PRIZE_STEPS; past the end is the lineup
  const [prizeStage, setPrizeStage] = useState("sealed"); // sealed, count, shown
  const [splashIdx, setSplashIdx] = useState(-1); // the result getting its full-screen moment
  const [confetti, setConfetti] = useState(false);
  const [unicorns, setUnicorns] = useState(false);
  const [sadRain, setSadRain] = useState(false);

  // Pitch / Q&A timer and raised hands. The host owns this and broadcasts it.
  const [live, setLive] = useState(() => freshLive(0));
  const [timerCfg, setTimerCfg] = useState(loadTimerCfg);
  const [liveOnline, setLiveOnline] = useState(false);
  const [wantHand, setWantHand] = useState(null); // a raise/lower the host hasn't confirmed yet

  const liveRef = useRef(live);
  const timerCfgRef = useRef(timerCfg);
  const liveChannelRef = useRef(null);
  const liveTeardownRef = useRef(Promise.resolve());
  const isCeoRef = useRef(false);
  const sessionIdRef = useRef(null);
  const roundRef = useRef(0);
  const candidateRef = useRef(null);
  const celebrateTimerRef = useRef(null);
  const hostIdRef = useRef(Math.random().toString(36).slice(2));

  const subscriptionRef = useRef(null);
  const sessionSubRef = useRef(null);
  const votesSubRef = useRef(null);
  const voteCountDebounceRef = useRef(null);
  const votePollRef = useRef(null);
  const claimsPollRef = useRef(null);

  const allVoters = [...people, ...(people.includes(CEO_NAME) ? [] : [CEO_NAME])];
  const pendingVoters = voterOrder.filter(
    (p) => !doneVoters.has(p) && !claimedVoters.has(p)
  );

  const currentCandidate = presentationOrder[currentRound] || null;
  const isLastRound = currentRound >= presentationOrder.length - 1;
  // Only people who actually joined are expected to vote; a listed name that
  // never showed up would otherwise keep "all votes in" from ever firing.
  const expectedVoters = voterOrder.filter(
    (p) => claimedVoters.has(p) && p !== currentCandidate
  );
  const totalVoters = expectedVoters.length;
  const roundVoteCount = expectedVoters.filter((p) => roundVotedNames.has(p)).length;
  const allRoundVotesIn = totalVoters > 0 && roundVoteCount >= totalVoters;

  const liveForRound = live.round === currentRound ? live : freshLive(currentRound);
  const myHandShown =
    !!activeVoter &&
    (liveForRound.speaker === activeVoter ||
      liveForRound.hands.some((h) => h.name === activeVoter));

  // Keep refs current for callbacks that outlive a render (realtime handlers,
  // intervals). Declared first so it runs before the effects below.
  useEffect(() => {
    isCeoRef.current = isCeo;
    sessionIdRef.current = sessionId;
    candidateRef.current = currentCandidate;
    timerCfgRef.current = timerCfg;
  });

  // Names are how votes are matched up, so two people can't share one.
  function addPerson() {
    const name = addName.trim();
    if (!name) return;
    const taken = [CEO_NAME, ...people].find((p) => p.toLowerCase() === name.toLowerCase());
    if (taken) {
      setAddError(
        taken === CEO_NAME
          ? `${CEO_NAME} is the host and is added automatically. He pitches and votes too.`
          : `${taken} is already on the list. Add a last initial to tell them apart.`
      );
      return;
    }
    setPeople((p) => [...p, name]);
    setAddName("");
    setAddError("");
  }

  useEffect(() => {
    try {
      localStorage.setItem(PENALTIES_KEY, JSON.stringify(penalties));
      localStorage.setItem(PENALTIES_REV_KEY, String(PENALTIES_REV));
    } catch { /* not saved; still applies to this tab */ }
  }, [penalties]);

  // Only the setup list is saved. Once a show starts, the session holds the names.
  useEffect(() => {
    if (phase !== "setup") return;
    try {
      localStorage.setItem(PEOPLE_KEY, JSON.stringify(people));
    } catch { /* not saved */ }
  }, [people, phase]);

  /* ── On mount: check URL for ?s=sessionId, restore voter from localStorage ── */
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sid = params.get("s");
    if (sid) {
      loadSession(sid);
    } else {
      const savedCeo = localStorage.getItem("vibe_ceo_session");
      if (savedCeo) {
        try {
          const { sessionId: savedSid } = JSON.parse(savedCeo);
          if (savedSid) {
            const url = new URL(window.location);
            url.searchParams.set("s", savedSid);
            window.history.replaceState({}, "", url);
            setIsCeo(true);
            loadSession(savedSid);
            return;
          }
        } catch (_) {}
      }
      setIsCeo(true);
      setPhase("setup");
    }
  }, []);

  async function loadSession(sid) {
    let data = null;
    let error = null;
    // A blip on first load shouldn't dump a participant onto the host's setup screen.
    for (let i = 0; i < 3; i++) {
      ({ data, error } = await supabase.from("sessions").select("*").eq("id", sid).maybeSingle());
      if (!error) break;
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
    if (error || !data) {
      console.error("Session not found", error);
      setIsCeo(true);
      setPhase("setup");
      return;
    }

    // The browser that created the session is the host, even before it claims a name.
    let host = false;
    try {
      host = JSON.parse(localStorage.getItem("vibe_ceo_session") || "null")?.sessionId === sid;
    } catch { /* unreadable storage: treat as a participant */ }

    const order = data.presentation_order || [];
    const round = data.current_round || 0;
    roundRef.current = round;
    sessionIdRef.current = sid;
    setSessionId(sid);
    setPeople(data.participants);
    setVoterOrder(data.voter_order);
    setPresentationOrder(order);
    setCurrentRound(round);
    setSessionLocked(data.locked || false);
    await loadClaims(sid);
    subscribeToClaims(sid);
    subscribeToSession(sid);

    // Restore voter identity from localStorage
    let voterName = null;
    try {
      const saved = JSON.parse(localStorage.getItem(`vibe_voter_${sid}`) || "null");
      if (saved?.voterName) {
        const { data: claimRows, error: claimErr } = await supabase
          .from("claims")
          .select("voter_name")
          .eq("session_id", sid)
          .eq("voter_name", saved.voterName);
        // If the check itself failed, trust this device rather than locking the person out.
        if (claimErr || (claimRows && claimRows.length > 0)) {
          voterName = saved.voterName;
          if (saved.isCeo) host = true;
        }
      }
    } catch { /* ignore a corrupt entry */ }

    if (host) {
      isCeoRef.current = true;
      setIsCeo(true);
    }
    if (voterName) setActiveVoter(voterName);

    if (data.phase === "results") {
      if (!host) {
        setPhase("voter-done");
        return;
      }
      if (order.length > 0 && (await calculateAndReveal(sid, order))) return;
    }

    if (voterName && order.length > 0) {
      const currentCand = order[round];
      if (currentCand) {
        const { data: myVotes } = await withRetry(
          () =>
            supabase
              .from("votes")
              .select("id")
              .eq("session_id", sid)
              .eq("voter_name", voterName)
              .eq("participant_name", currentCand)
              .limit(1),
          2
        );
        if (myVotes && myVotes.length > 0) setMyVoteSubmitted(true);
      }
      setPhase("voting");
      return;
    }

    setPhase("login");
  }

  /** Apply the shared session row, from realtime or from the polling fallback. */
  function applySessionRow(row) {
    if (!row) return;
    if (row.locked != null) setSessionLocked(row.locked);
    if (row.presentation_order && row.presentation_order.length > 0) {
      const order = row.presentation_order;
      setPresentationOrder((prev) => (sameList(prev, order) ? prev : order));
    }
    // Rounds only move forward, so a late or repeated message can't wipe
    // scores someone is in the middle of entering.
    if (row.current_round != null && row.current_round > roundRef.current) {
      roundRef.current = row.current_round;
      setCurrentRound(row.current_round);
      setMyVoteSubmitted(false);
      setRoundScores({});
      setVoteError(null);
      setRoundVotedNames(new Set());
    }
    if (row.phase === "results" && !isCeoRef.current) setPhase("voter-done");
  }

  async function syncSession(sid) {
    const { data } = await supabase
      .from("sessions")
      .select("phase, locked, current_round, presentation_order")
      .eq("id", sid)
      .maybeSingle();
    if (data && sessionIdRef.current === sid) applySessionRow(data);
  }

  async function loadClaims(sid) {
    const { data } = await supabase
      .from("claims")
      .select("voter_name, status")
      .eq("session_id", sid);
    if (!data) return;
    const claimed = new Set();
    const done = new Set();
    data.forEach((c) => {
      claimed.add(c.voter_name);
      if (c.status === "done") done.add(c.voter_name);
    });
    setClaimedVoters(claimed);
    setDoneVoters(done);
  }

  function subscribeToClaims(sid) {
    if (subscriptionRef.current) {
      supabase.removeChannel(subscriptionRef.current);
    }
    const channel = supabase
      .channel(`claims-${sid}-${++channelSeq}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "claims", filter: `session_id=eq.${sid}` },
        () => loadClaims(sid)
      )
      .subscribe();
    subscriptionRef.current = channel;
  }

  function subscribeToSession(sid) {
    if (sessionSubRef.current) {
      supabase.removeChannel(sessionSubRef.current);
    }
    const channel = supabase
      .channel(`session-${sid}-${++channelSeq}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "sessions", filter: `id=eq.${sid}` },
        (payload) => applySessionRow(payload.new)
      )
      .subscribe();
    sessionSubRef.current = channel;
  }

  function subscribeToVotes(sid, candidateName) {
    if (votesSubRef.current) {
      supabase.removeChannel(votesSubRef.current);
    }
    loadRoundVoteCount(sid, candidateName);
    const channel = supabase
      .channel(`votes-${sid}-${++channelSeq}`)
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "votes", filter: `session_id=eq.${sid}` },
        () => {
          // Debounce: a single submit fires 5 INSERTs; many voters at once
          // would otherwise trigger a query storm on every connected device.
          if (voteCountDebounceRef.current) clearTimeout(voteCountDebounceRef.current);
          voteCountDebounceRef.current = setTimeout(
            () => loadRoundVoteCount(sid, candidateName),
            500
          );
        }
      )
      .subscribe();
    votesSubRef.current = channel;
  }

  async function loadRoundVoteCount(sid, candidateName) {
    const { data } = await supabase
      .from("votes")
      .select("voter_name")
      .eq("session_id", sid)
      .eq("participant_name", candidateName);
    // Ignore an answer that arrives after the show has moved to the next presenter.
    if (!data || candidateRef.current !== candidateName) return;
    setRoundVotedNames(new Set(data.map((v) => v.voter_name)));
  }

  useEffect(() => {
    return () => {
      if (subscriptionRef.current) supabase.removeChannel(subscriptionRef.current);
      if (sessionSubRef.current) supabase.removeChannel(sessionSubRef.current);
      if (votesSubRef.current) supabase.removeChannel(votesSubRef.current);
      if (votePollRef.current) clearInterval(votePollRef.current);
      if (claimsPollRef.current) clearInterval(claimsPollRef.current);
      if (celebrateTimerRef.current) clearTimeout(celebrateTimerRef.current);
    };
  }, []);

  // Fallback for the shared session row. Realtime normally delivers round
  // changes in under a second, but a phone that slept or dropped Wi-Fi misses
  // them; this catches it up within a few seconds and whenever it wakes.
  useEffect(() => {
    if (!sessionId || (phase !== "login" && phase !== "voting")) return;
    const sid = sessionId;
    const id = setInterval(() => {
      if (!document.hidden) syncSession(sid);
    }, 4000);
    const onWake = () => {
      if (document.hidden) return;
      syncSession(sid);
      loadClaims(sid);
    };
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("online", onWake);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", onWake);
      window.removeEventListener("online", onWake);
    };
  }, [sessionId, phase]);

  // Polling fallback for the claim/join count during login, so the CEO sees an
  // accurate "joined" tally before locking even under a burst of 40 joins.
  useEffect(() => {
    if ((phase === "login" || phase === "setup") && sessionId) {
      if (claimsPollRef.current) clearInterval(claimsPollRef.current);
      claimsPollRef.current = setInterval(() => loadClaims(sessionId), 4000);
      return () => {
        if (claimsPollRef.current) clearInterval(claimsPollRef.current);
      };
    }
  }, [phase, sessionId]);

  // Auto-transition to voting when presentation_order is set and voter has claimed
  useEffect(() => {
    if (phase === "login" && activeVoter && presentationOrder.length > 0) {
      setPhase("voting");
    }
  }, [phase, activeVoter, presentationOrder]);

  // When round changes or voting starts, subscribe to votes and check if already voted
  useEffect(() => {
    if (phase === "voting" && sessionId && currentCandidate) {
      const candidate = currentCandidate;
      subscribeToVotes(sessionId, candidate);

      if (activeVoter) {
        supabase
          .from("votes")
          .select("id")
          .eq("session_id", sessionId)
          .eq("voter_name", activeVoter)
          .eq("participant_name", candidate)
          .limit(1)
          .then(({ data }) => {
            if (data && data.length > 0 && candidateRef.current === candidate) {
              setMyVoteSubmitted(true);
            }
          });
      }

      // Polling fallback: at 40 concurrent voters, Supabase realtime can
      // throttle/drop postgres_changes events. Poll the live count every 3s
      // so the CEO's "X of Y voted" gauge stays accurate regardless.
      if (votePollRef.current) clearInterval(votePollRef.current);
      votePollRef.current = setInterval(() => {
        loadRoundVoteCount(sessionId, currentCandidate);
      }, 3000);
      return () => {
        if (votePollRef.current) clearInterval(votePollRef.current);
      };
    }
  }, [phase, sessionId, currentRound, currentCandidate]);

  /* ── Timer + raised hands: one broadcast channel per session ── */
  function broadcastLive() {
    const ch = liveChannelRef.current;
    if (!ch) return;
    ch.send({
      type: "broadcast",
      event: "state",
      payload: { ...toBroadcast(liveRef.current, timerCfgRef.current, Date.now()), hid: hostIdRef.current },
    });
  }

  function commitLive(next) {
    liveRef.current = next;
    setLive(next);
    try {
      if (sessionIdRef.current) localStorage.setItem(liveKey(sessionIdRef.current), JSON.stringify(next));
    } catch { /* storage full or blocked: the timer still works for this tab */ }
    broadcastLive();
  }

  /** Host only: apply a timer or queue action and tell everyone. */
  function hostApply(action) {
    if (!isCeoRef.current) return;
    const next = reduceLive(liveRef.current, action, Date.now(), timerCfgRef.current);
    if (next !== liveRef.current) commitLive(next);
  }

  function updateTimerCfg(patch) {
    const next = normalizeTimerCfg({ ...timerCfgRef.current, ...patch });
    timerCfgRef.current = next;
    setTimerCfg(next);
    try {
      localStorage.setItem(TIMER_CFG_KEY, JSON.stringify(next));
    } catch { /* not saved for next time; still applies now */ }
    // Counts as a host action, so a second host tab picks it up instead of overriding it.
    commitLive({ ...liveRef.current, v: liveRef.current.v + 1 });
  }

  function toggleHand() {
    setWantHand((pending) => !(pending ?? myHandShown));
  }

  useEffect(() => {
    if (!sessionId || phase !== "voting") return;
    const sid = sessionId;
    let closed = false;
    let lastOpen = 0;

    if (isCeo) {
      // A host refresh picks the clock and queue back up where they were.
      try {
        const saved = JSON.parse(localStorage.getItem(liveKey(sid)) || "null");
        if (saved && typeof saved.round === "number" && Array.isArray(saved.hands)) {
          liveRef.current = saved;
          setLive(saved);
        }
      } catch { /* start clean */ }
    }

    const close = () => {
      const ch = liveChannelRef.current;
      liveChannelRef.current = null;
      if (!ch) return;
      liveTeardownRef.current = liveTeardownRef.current
        .then(() => supabase.removeChannel(ch))
        .catch(() => {});
    };

    const open = async () => {
      lastOpen = Date.now();
      // Asking for a topic that is still being left hands back the dying
      // channel, so wait for any previous one to finish closing.
      await liveTeardownRef.current;
      if (closed || liveChannelRef.current) return;
      const ch = supabase.channel(`live-${sid}`, { config: { broadcast: { self: false } } });
      liveChannelRef.current = ch;
      ch.on("broadcast", { event: "state" }, ({ payload }) => {
        if (!payload) return;
        if (isCeoRef.current) {
          // The host has this session open in a second tab or window. Follow
          // whichever one acted last, so two copies never fight over the clock
          // everyone else is watching.
          const mine = liveRef.current;
          const theirsIsNewer =
            payload.round > mine.round ||
            (payload.round === mine.round &&
              (payload.v > mine.v || (payload.v === mine.v && payload.hid > hostIdRef.current)));
          if (!theirsIsNewer) return;
          const cfg = normalizeTimerCfg(payload);
          timerCfgRef.current = cfg;
          setTimerCfg(cfg);
        }
        const next = syncFromHost(liveRef.current, payload, Date.now());
        liveRef.current = next;
        setLive(next);
      });
      ch.on("broadcast", { event: "hand" }, ({ payload }) => {
        if (!isCeoRef.current || !payload?.name) return;
        if (payload.round !== liveRef.current.round) return;
        hostApply({ type: payload.up ? "handUp" : "handDown", name: payload.name });
      });
      ch.on("broadcast", { event: "hello" }, () => {
        if (isCeoRef.current) broadcastLive();
      });
      ch.subscribe((status) => {
        if (closed || liveChannelRef.current !== ch) return;
        const ok = status === "SUBSCRIBED";
        setLiveOnline(ok);
        if (!ok) return;
        if (isCeoRef.current) broadcastLive();
        else ch.send({ type: "broadcast", event: "hello", payload: {} });
      });
    };
    open();

    // Host heartbeat: latecomers and anyone who missed a message are back in
    // step within two seconds. Also reopens a channel that gave up rejoining.
    const beat = setInterval(() => {
      const ch = liveChannelRef.current;
      if (ch && ch.state === "joined") {
        setLiveOnline(true);
        if (isCeoRef.current) broadcastLive();
        return;
      }
      setLiveOnline(false);
      if (isCeoRef.current && ch) broadcastLive(); // falls back to HTTP while the socket is down
      if (Date.now() - lastOpen > 15000) {
        close();
        open();
      }
    }, 2000);

    return () => {
      closed = true;
      clearInterval(beat);
      close();
      setLiveOnline(false);
    };
  }, [sessionId, isCeo, phase === "voting"]);

  // Host: a new presenter starts with a fresh clock and an empty queue.
  useEffect(() => {
    if (!isCeo || phase !== "voting" || !sessionId) return;
    if (liveRef.current.round !== currentRound) {
      commitLive({ ...freshLive(currentRound), v: liveRef.current.v + 1 });
    }
  }, [isCeo, phase, sessionId, currentRound]);

  // Participant: keep asking until the host's queue shows the change, so a
  // dropped message can't lose a raised hand.
  useEffect(() => {
    if (wantHand === null) return;
    if (wantHand === myHandShown) {
      setWantHand(null);
      return;
    }
    if (phase !== "voting" || !activeVoter) return;
    const send = () => {
      const ch = liveChannelRef.current;
      if (!ch) return;
      ch.send({
        type: "broadcast",
        event: "hand",
        payload: { name: activeVoter, up: wantHand, round: currentRound },
      });
    };
    send();
    const id = setInterval(send, 1500);
    return () => clearInterval(id);
  }, [wantHand, myHandShown, phase, activeVoter, currentRound]);

  useEffect(() => {
    setWantHand(null);
  }, [currentRound]);

  // Fetch the shirt photos during the intro so the reveal isn't a blank box
  // while they download.
  useEffect(() => {
    if (phase !== "prizes") return;
    SHIRT_IMAGES.forEach(({ src }) => {
      new Image().src = src;
    });
  }, [phase]);

  // Each prize screen starts at the top.
  useEffect(() => {
    if (phase === "prizes") window.scrollTo(0, 0);
  }, [phase, prizeStep, prizeStage]);

  function startPrizeIntro() {
    setPrizeStep(0);
    setPrizeStage("sealed");
    setPhase("prizes");
  }

  /** Confetti for `ms`. One shared timer, so overlapping calls extend instead of cutting short. */
  function celebrate(ms, big = false) {
    setConfetti(true);
    if (big) setUnicorns(true);
    if (celebrateTimerRef.current) clearTimeout(celebrateTimerRef.current);
    celebrateTimerRef.current = setTimeout(() => {
      setConfetti(false);
      setUnicorns(false);
    }, ms);
  }

  /* ── CEO: Start the show ── */
  async function startShow() {
    if (people.length < 2) return;
    const allNames = [...people, ...(people.includes(CEO_NAME) ? [] : [CEO_NAME])];
    const vOrder = shuffle(allNames);
    setVoterOrder(vOrder);

    const { data, error } = await supabase
      .from("sessions")
      .insert({
        phase: "login",
        participants: allNames,
        presentation_order: [],
        voter_order: vOrder,
        current_round: 0,
        locked: false,
      })
      .select()
      .single();

    if (error) {
      console.error("Failed to create session", error);
      return;
    }
    const sid = data.id;
    sessionIdRef.current = sid;
    roundRef.current = 0;
    isCeoRef.current = true;
    liveRef.current = freshLive(0);
    setLive(liveRef.current);
    setSessionId(sid);
    setIsCeo(true);
    setCurrentRound(0);
    setSessionLocked(false);
    const url = new URL(window.location);
    url.searchParams.set("s", sid);
    window.history.replaceState({}, "", url);
    localStorage.setItem("vibe_ceo_session", JSON.stringify({ sessionId: sid }));
    subscribeToClaims(sid);
    subscribeToSession(sid);
    setPhase("login");
  }

  async function lockNamesAndRevealPrizes() {
    if (!sessionId) return;
    const { error } = await withRetry(() =>
      supabase.from("sessions").update({ locked: true }).eq("id", sessionId)
    );
    if (error) {
      alert("Couldn't lock the names. Check your connection and try again.");
      return;
    }
    setSessionLocked(true);
    startPrizeIntro();
  }

  // After a host refresh mid-intro: names are already locked, so pick up from here.
  function resumeIntro(toWheel) {
    if (toWheel) {
      setPhase("spin");
      return;
    }
    startPrizeIntro();
  }

  function startSpinFromPrizes() {
    setPhase("spin");
  }

  async function onWheelComplete(orderedNames) {
    setPresentationOrder(orderedNames);
    setCurrentRound(0);
    setMyVoteSubmitted(false);
    setRoundScores({});
    setRoundVotedNames(new Set());
    roundRef.current = 0;
    const { error } = await withRetry(() =>
      supabase
        .from("sessions")
        .update({ presentation_order: orderedNames, current_round: 0, phase: "voting" })
        .eq("id", sessionId)
    );
    if (error) {
      alert("Couldn't share the presentation order. Check your connection, then use Reset if voters stay on the waiting screen.");
    }
    setPhase("voting");
  }

  async function requestVoting(voter) {
    setPendingVoter(voter);
    setShowLock(true);
  }

  async function unlockAndVote() {
    setShowLock(false);
    const voter = pendingVoter;

    const { error } = await withRetry(() =>
      supabase.from("claims").insert({
        session_id: sessionId,
        voter_name: voter,
        status: "claimed",
      })
    );

    if (error) {
      if (error.code === "23505") {
        alert(`${voter} has already been claimed by someone else!`);
        return;
      }
      console.error("Claim failed", error);
      alert("Couldn't join — check your connection and try again.");
      return;
    }

    setClaimedVoters((prev) => new Set([...prev, voter]));
    setActiveVoter(voter);
    setRoundScores({});
    setMyVoteSubmitted(false);

    // Persist identity so refresh doesn't log out
    localStorage.setItem(`vibe_voter_${sessionId}`, JSON.stringify({ voterName: voter, isCeo }));

    if (presentationOrder.length > 0) {
      setPhase("voting");
    }
  }

  function setScore(catId, val) {
    setRoundScores((prev) => ({ ...prev, [catId]: val }));
  }

  async function submitRoundVote() {
    const voter = activeVoter;
    const candidate = currentCandidate;
    if (!voter || !candidate || submitting) return;

    const rows = CATEGORIES.map((cat) => ({
      session_id: sessionId,
      voter_name: voter,
      participant_name: candidate,
      category_id: cat.id,
      score: roundScores[cat.id],
      is_ceo: isCeo,
    }));

    setSubmitting(true);
    setVoteError(null);

    // Retry on transient failures so votes don't silently vanish under load.
    // ignoreDuplicates makes a retry safe: if the first attempt was saved but
    // its reply got lost, the repeat is a no-op. (Without it the repeat is an
    // update, which the database refuses, and the voter saw a false failure.)
    const { error } = await withRetry(() =>
      supabase.from("votes").upsert(rows, {
        onConflict: "session_id,voter_name,participant_name,category_id",
        ignoreDuplicates: true,
      })
    );

    setSubmitting(false);
    // The host moved on while this was in flight: don't mark the new presenter as voted.
    if (candidateRef.current !== candidate) return;

    if (error) {
      console.error("Vote write failed", error);
      setVoteError("Your vote didn't go through. Tap to try again.");
      return;
    }

    setMyVoteSubmitted(true);
    setRoundScores({});
  }

  async function advanceRound() {
    if (!sessionId) return;
    const nextRound = currentRound + 1;
    const { error } = await withRetry(() =>
      supabase.from("sessions").update({ current_round: nextRound }).eq("id", sessionId)
    );
    if (error) {
      alert("Couldn't move to the next presenter. Check your connection and try again.");
      return;
    }
    roundRef.current = nextRound;
    setCurrentRound(nextRound);
    setMyVoteSubmitted(false);
    setRoundScores({});
    setVoteError(null);
    setRoundVotedNames(new Set());
  }

  /** Tally every vote and open the results screen. Returns false if the votes couldn't be loaded. */
  async function calculateAndReveal(sid = sessionId, order = presentationOrder) {
    if (tallyingRef.current) return false;
    tallyingRef.current = true;
    setTallying(true);
    let allVoteRows;
    try {
      // Page past the 1000-row cap so large sessions tally every vote.
      allVoteRows = await fetchAllRows("votes", (q) => q.eq("session_id", sid));
    } catch (e) {
      console.error("Failed to load votes for results", e);
      alert("Couldn't load all votes — check your connection and try again.");
      return false;
    } finally {
      tallyingRef.current = false;
      setTallying(false);
    }
    if (!allVoteRows) return false;

    // Rank the people who presented. Someone on the list who never joined, or
    // who was skipped before anyone scored them, has no scores and is left out:
    // they must not end up "last" and stuck with the penalty.
    const scored = placeResults(computeResults(allVoteRows, order, CATEGORIES), NO_PODIUM);
    // A refresh mid-reveal reopens the cards that were already scratched off.
    const already = loadSaved(revealedKey(sid), [], Array.isArray);
    const shown = scored.map((r) => already.includes(r.name));
    setResults(scored);
    setRevealed(shown);
    setCountingIdx(-1);
    setAllRevealed(shown.length > 0 && shown.every(Boolean));
    setPhase("results");
    withRetry(() => supabase.from("sessions").update({ phase: "results" }).eq("id", sid));
    return true;
  }

  /* ── Results reveal: one card at a time. Scratch, then 3, 2, 1, then the name. ── */
  function startReveal(idx) {
    // One at a time: nothing starts while a count is running or a winner is still up on screen.
    if (countingIdx !== -1 || splashIdx !== -1 || revealed[idx]) return;
    setCountingIdx(idx);
  }

  // For when scratching is being difficult: counts down the lowest place still hidden.
  function revealNext() {
    const idx = revealed.lastIndexOf(false);
    if (idx !== -1) startReveal(idx);
  }

  function revealSlot(idx) {
    setCountingIdx(-1);
    const next = revealed.map((r, i) => r || i === idx);
    setRevealed(next);
    try {
      localStorage.setItem(revealedKey(sessionId), JSON.stringify(results.filter((_, i) => next[i]).map((r) => r.name)));
    } catch { /* not saved: a refresh would reseal the cards */ }
    const prizeRank = results[idx]?.prizeRank;
    const cameLast = idx === results.length - 1 && results.length > 1;
    if (cameLast) {
      setSadRain(true);
      setTimeout(() => setSadRain(false), 6000);
    }
    if (prizeRank || cameLast) setSplashIdx(idx);
    if (prizeRank === 1) celebrate(7000, true);
    else if (prizeRank) celebrate(3500);
    if (next.every(Boolean)) {
      setAllRevealed(true);
      celebrate(7000, true);
    }
  }

  useEffect(() => {
    if (countingIdx === -1) return;
    const el = document.getElementById(`result-card-${countingIdx}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [countingIdx]);

  /* ── Current round voting state ── */
  const roundComplete = CATEGORIES.every((c) => roundScores[c.id] != null);
  const roundTotal = CATEGORIES.reduce((s, c) => s + (roundScores[c.id] || 0), 0);

  function resetShow() {
    if (!window.confirm("Reset the show? This ends the current session for everyone.")) return;
    if (subscriptionRef.current) supabase.removeChannel(subscriptionRef.current);
    if (sessionSubRef.current) supabase.removeChannel(sessionSubRef.current);
    if (votesSubRef.current) supabase.removeChannel(votesSubRef.current);
    localStorage.removeItem("vibe_ceo_session");
    if (sessionId) {
      localStorage.removeItem(`vibe_voter_${sessionId}`);
      localStorage.removeItem(liveKey(sessionId));
      localStorage.removeItem(revealedKey(sessionId));
    }
    sessionIdRef.current = null;
    roundRef.current = 0;
    liveRef.current = freshLive(0);
    setLive(liveRef.current);
    setWantHand(null);
    setPrizeStep(0);
    setPrizeStage("sealed");
    setSplashIdx(-1);
    setSessionId(null);
    setActiveVoter(null);
    setIsCeo(true);
    setSessionLocked(false);
    const url = new URL(window.location);
    url.searchParams.delete("s");
    window.history.replaceState({}, "", url);
    setPhase("setup");
    setDoneVoters(new Set());
    setClaimedVoters(new Set());
    setCurrentRound(0);
    setRoundScores({});
    setMyVoteSubmitted(false);
    setRoundVotedNames(new Set());
    setResults([]);
    setRevealed([]);
    setAllRevealed(false);
    setVoterOrder([]);
    setPresentationOrder([]);
    setCountingIdx(-1);
    // Back to the setup list, not the names of the session being left: resetting
    // out of an old session used to replace the roster with that session's people.
    setPeople(loadPeople());
  }

  const ceoResetBtn = isCeo && phase !== "setup" ? (
    <button
      onClick={resetShow}
      style={{
        position: "fixed", top: 10, right: 10, zIndex: 10000,
        background: "rgba(255,50,50,0.15)", border: "1px solid rgba(255,50,50,0.3)",
        borderRadius: 10, padding: "6px 14px", cursor: "pointer",
        color: "rgba(255,100,100,0.7)", fontSize: 11, fontWeight: 700,
        fontFamily: "var(--font-mono)", letterSpacing: 0.5,
        backdropFilter: "blur(8px)", transition: "all 0.2s",
      }}
      onMouseEnter={(e) => { e.currentTarget.style.background = "rgba(255,50,50,0.3)"; e.currentTarget.style.color = "#fff"; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = "rgba(255,50,50,0.15)"; e.currentTarget.style.color = "rgba(255,100,100,0.7)"; }}
    >
      Reset
    </button>
  ) : null;

  /* ─── STYLES ─────────────────────────────────────────────────── */
  const S = {
    root: {
      minHeight: "100vh",
      background:
        "radial-gradient(ellipse 100% 80% at 50% -10%, #0a1033 0%, #060608 55%, #050505 100%)",
      fontFamily: "var(--font-body)",
      color: "#FFFAD0",
      position: "relative",
      overflow: "hidden",
    },
    page: {
      position: "relative",
      zIndex: 1,
      maxWidth: 1100,
      margin: "0 auto",
      padding: "40px 24px 40px",
    },
    title: {
      fontFamily: "var(--font-display)",
      color: "#FFFAD0",
      fontWeight: 500,
      letterSpacing: "-1px",
      lineHeight: 0.95,
    },
    card: (color = "rgba(255,250,208,0.04)") => ({
      background: color,
      border: "1px solid rgba(0,17,255,0.45)",
      borderRadius: 6,
      padding: 24,
      backdropFilter: "blur(8px)",
      boxShadow: "inset 0 1px 0 rgba(255,250,208,0.04)",
    }),
    btn: (bg = "#0011FF", color = "#FFFAD0") => ({
      background: bg,
      color,
      border: "1px solid rgba(255,250,208,0.18)",
      borderRadius: 4,
      padding: "14px 32px",
      fontWeight: 700,
      fontSize: 14,
      cursor: "pointer",
      fontFamily: "var(--font-mono)",
      letterSpacing: 1,
      textTransform: "uppercase",
      transition: "transform 0.15s, box-shadow 0.15s, filter 0.15s",
      boxShadow: "0 4px 24px rgba(0,17,255,0.25)",
    }),
    label: {
      fontSize: 10,
      fontWeight: 700,
      letterSpacing: 2,
      color: "#FFFAD0",
      background: "#0011FF",
      textTransform: "uppercase",
      marginBottom: 12,
      padding: "4px 9px",
      borderRadius: 3,
      display: "inline-block",
      fontFamily: "var(--font-mono)",
    },
  };

  /* ═══════════════════════════════════════════════════════════════
     PHASE: LOADING
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "loading")
    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <div
          className="tk-page"
          style={{
            ...S.page,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "80vh",
            flexDirection: "column",
            gap: 16,
          }}
        >
          <TenkaraLogo size={34} />
          <h1 style={{ ...S.title, fontSize: 32, margin: 0 }}>
            Summoning…
          </h1>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 2, color: "#8FA0FF" }}>
            STATUS: WAKING THE JUDGES
          </span>
        </div>
      </div>
    );

  /* ═══════════════════════════════════════════════════════════════
     PHASE: SETUP
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "setup")
    return (
      <div style={S.root}>

        <StarBg />
        {ceoResetBtn}
        <div className="tk-page" style={S.page}>
          <div style={{ textAlign: "center", marginBottom: 40 }}>
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 18 }}>
              <TenkaraLogo size={30} />
            </div>
            <ShowTitle big />
            <p
              style={{
                color: "rgba(255,250,208,0.6)",
                fontSize: 13,
                margin: "26px 0 0",
                fontFamily: "var(--font-mono)",
                letterSpacing: 2,
                lineHeight: 1.6,
              }}
            >
              FIVE CATEGORIES — 25 POINTS — ONE PERSON EATS SOMETHING AWFUL
            </p>
          </div>

          <div
            className="tk-setup-grid"
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1fr",
              gap: 28,
            }}
          >
            {/* Left: Participants */}
            <div style={S.card()}>
              <span style={S.label}>
                Participants & Voters ({people.length})
              </span>
              <p
                style={{
                  color: "rgba(255,255,255,0.5)",
                  fontSize: 13,
                  marginTop: 0,
                  marginBottom: 16,
                }}
              >
                Everyone on this list pitches a program and votes on everyone
                else's. The wheel picks the order. Ben hosts, pitches and votes
                like anyone else.
              </p>

              <div style={{ display: "flex", gap: 8, marginBottom: addError ? 6 : 16 }}>
                <input
                  value={addName}
                  onChange={(e) => {
                    setAddName(e.target.value);
                    setAddError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addPerson();
                  }}
                  placeholder="Add a name…"
                  style={{
                    flex: 1,
                    background: "rgba(255,255,255,0.08)",
                    border: "1px solid rgba(255,255,255,0.15)",
                    borderRadius: 10,
                    padding: "10px 14px",
                    color: "#fff",
                    fontFamily: "inherit",
                    fontSize: 14,
                    outline: "none",
                  }}
                />
                <button
                  onClick={addPerson}
                  aria-label="Add name"
                  style={{ ...S.btn(), padding: "10px 18px", fontSize: 18 }}
                >
                  +
                </button>
              </div>
              {addError && (
                <div role="alert" style={{ color: "#FF6B6B", fontSize: 12, marginBottom: 12 }}>{addError}</div>
              )}

              <div style={{ maxHeight: 400, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
                {people.map((p, i) => {
                  const hasPenalty = !!penalties[p];
                  const isEditing = editingPenalty === p;
                  return (
                    <div key={i}>
                      <div
                        style={{
                          display: "flex", alignItems: "center", gap: 8,
                          background: isEditing ? "rgba(255,107,107,0.1)" : "rgba(255,255,255,0.06)",
                          border: `1px solid ${isEditing ? "rgba(255,107,107,0.3)" : "rgba(255,255,255,0.1)"}`,
                          borderRadius: 14, padding: "8px 12px 8px 8px", fontSize: 13,
                          cursor: "pointer", transition: "all 0.15s",
                        }}
                        onDoubleClick={() => { setEditingPenalty(p); setPenaltyDraft(penalties[p] || ""); }}
                        title={hasPenalty ? `Penalty: ${penalties[p]}` : "Double-click to add penalty"}
                      >
                        <div style={{
                          width: 24, height: 24, borderRadius: "50%",
                          background: AVATAR_COLORS[i % AVATAR_COLORS.length],
                          display: "flex", alignItems: "center", justifyContent: "center",
                          fontSize: 9, fontWeight: 900, color: "#000", flexShrink: 0,
                        }}>{initials(p)}</div>
                        <span style={{ color: "#fff", flex: 1 }}>{p}</span>
                        <div style={{
                          width: 8, height: 8, borderRadius: "50%", flexShrink: 0,
                          background: hasPenalty ? "#FF6B6B" : "rgba(255,255,255,0.15)",
                          boxShadow: hasPenalty ? "0 0 6px rgba(255,107,107,0.5)" : "none",
                        }} title={hasPenalty ? "Penalty assigned" : "No penalty"} />
                        <span onClick={(e) => { e.stopPropagation(); setPeople((prev) => prev.filter((_, j) => j !== i)); }}
                          style={{ cursor: "pointer", color: "rgba(255,255,255,0.3)", fontWeight: 700, lineHeight: 1, fontSize: 16 }}>×</span>
                      </div>
                      {hasPenalty && !isEditing && (
                        <div style={{ fontSize: 11, color: "rgba(255,107,107,0.5)", padding: "2px 0 0 36px", fontStyle: "italic" }}>
                          {penalties[p]}
                        </div>
                      )}
                      {isEditing && (
                        <div style={{ display: "flex", gap: 6, padding: "6px 0 0 36px" }}>
                          <input
                            autoFocus
                            value={penaltyDraft}
                            onChange={(e) => setPenaltyDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                setPenalties((prev) => ({ ...prev, [p]: penaltyDraft.trim() || undefined }));
                                if (!penaltyDraft.trim()) setPenalties((prev) => { const n = { ...prev }; delete n[p]; return n; });
                                setEditingPenalty(null);
                              }
                              if (e.key === "Escape") setEditingPenalty(null);
                            }}
                            placeholder="Type penalty... (Enter to save, Esc to cancel)"
                            style={{
                              flex: 1, background: "rgba(255,107,107,0.08)", border: "1px solid rgba(255,107,107,0.2)",
                              borderRadius: 8, padding: "6px 10px", color: "#FF6B6B", fontFamily: "inherit",
                              fontSize: 12, outline: "none",
                            }}
                          />
                          <button onClick={() => {
                            if (penaltyDraft.trim()) setPenalties((prev) => ({ ...prev, [p]: penaltyDraft.trim() }));
                            else setPenalties((prev) => { const n = { ...prev }; delete n[p]; return n; });
                            setEditingPenalty(null);
                          }} style={{ ...S.btn("rgba(255,107,107,0.2)", "#FF6B6B"), padding: "4px 12px", fontSize: 11 }}>Save</button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
              <div style={{ marginTop: 8, fontSize: 11, color: "rgba(255,255,255,0.25)" }}>
                <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "#FF6B6B", marginRight: 4, verticalAlign: "middle" }} /> = penalty assigned.
                Double-click a name to add or edit one. Anyone still blank can be filled in on the results screen.
              </div>
              {(people.length !== INITIAL_PEOPLE.length || people.some((n) => !INITIAL_PEOPLE.includes(n))) && (
                <button
                  type="button"
                  onClick={() => setPeople(INITIAL_PEOPLE)}
                  style={{ ...liveBtn("transparent", "rgba(255,250,208,0.6)"), marginTop: 10, fontSize: 11 }}
                >
                  Restore the full roster ({INITIAL_PEOPLE.length} + {CEO_NAME})
                </button>
              )}
              {penalties[CEO_NAME] && (
                <div style={{ marginTop: 8, fontSize: 11, color: "rgba(255,250,208,0.4)", fontStyle: "italic" }}>
                  {CEO_NAME} is playing too, but can't take first, second or third. His penalty if he comes last: {penalties[CEO_NAME]}.
                </div>
              )}
            </div>

            {/* Right: Rubric */}
            <div style={S.card()}>
              <span style={S.label}>Scoring Rubric — 25 Points Total</span>
              <div
                style={{
                  background: "rgba(0,17,255,0.08)",
                  border: "1px solid rgba(0,17,255,0.3)",
                  borderRadius: 6,
                  padding: "10px 14px",
                  marginBottom: 16,
                  fontSize: 13,
                  color: "rgba(255,250,208,0.7)",
                }}
              >
                <strong style={{ color: "#FFFAD0" }}>Everyone votes 1–5</strong> in
                each category, Ben included. Every vote counts the same.
                <br />
                <strong style={{ color: "#8FA0FF" }}>Each category scores its median:</strong>{" "}
                the middle vote, so one harsh or generous score can't swing it.
                <br />
                <strong style={{ color: "#fff" }}>
                  Max total: 25 pts. Ties go to the higher average.
                </strong>
              </div>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  gap: 10,
                }}
              >
                {CATEGORIES.map((cat) => (
                  <div
                    key={cat.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 14,
                      background: "rgba(255,255,255,0.03)",
                      borderRadius: 4,
                      padding: "12px 14px",
                      borderLeft: "2px solid #0011FF",
                    }}
                  >
                    <div
                      style={{
                        flexShrink: 0,
                        width: 34,
                        height: 34,
                        background: "#0011FF",
                        color: "#FFFAD0",
                        fontFamily: "var(--font-mono)",
                        fontWeight: 700,
                        fontSize: 14,
                        borderRadius: 3,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {cat.icon}
                    </div>
                    <div>
                      <div
                        style={{
                          fontWeight: 700,
                          color: "#FFFAD0",
                          fontSize: 14,
                          marginBottom: 2,
                        }}
                      >
                        {cat.name}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: "rgba(255,250,208,0.5)",
                        }}
                      >
                        {cat.desc}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div style={{ ...S.card(), marginTop: 28, display: "flex", alignItems: "center", flexWrap: "wrap", gap: "12px 28px" }}>
            <span style={{ ...S.label, marginBottom: 0 }}>Timer</span>
            <DurationStepper label="Pitch" ms={timerCfg.pitchMs} onChange={(ms) => updateTimerCfg({ pitchMs: ms })} />
            <DurationStepper label="Q&A" ms={timerCfg.qaMs} onChange={(ms) => updateTimerCfg({ qaMs: ms })} />
            <span style={{ color: "rgba(255,250,208,0.45)", fontSize: 12 }}>
              You start each clock yourself, and can change these between presenters.
            </span>
          </div>

          <div style={{ textAlign: "center", marginTop: 32 }}>
            <button
              onClick={startShow}
              style={{
                ...S.btn(),
                fontSize: 20,
                padding: "18px 56px",
                boxShadow: "0 6px 32px rgba(0,17,255,0.4)",
              }}
            >
              Let the Games Begin 😈
            </button>
            {people.length < 2 && (
              <p
                style={{
                  color: "#FF6B6B",
                  fontSize: 13,
                  marginTop: 12,
                }}
              >
                Need at least 2 participants
              </p>
            )}
          </div>
        </div>
      </div>
    );

  /* ═══════════════════════════════════════════════════════════════
     PHASE: LOGIN — Claim your name
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "login") {
    const claimedCount = claimedVoters.size;
    const ceoHasClaimed = isCeo && activeVoter != null;
    const canLock = ceoHasClaimed && claimedCount >= 2 && !sessionLocked;
    const canResume = isCeo && sessionLocked && presentationOrder.length === 0;

    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        {showLock && pendingVoter && (
          <LockScreen
            voterName={pendingVoter}
            onUnlock={unlockAndVote}
            onCancel={() => {
              setShowLock(false);
              setPendingVoter(null);
            }}
          />
        )}
        <div className="tk-page" style={S.page}>
          <div style={{ textAlign: "center", marginBottom: 32 }}>
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
              <TenkaraLogo size={24} />
            </div>
            <ShowTitle />
            <h1 style={{ ...S.title, fontSize: "clamp(26px, 6vw, 38px)", margin: "30px 0 8px" }}>
              {activeVoter && !isCeo ? `You're in, ${activeVoter}` : "Claim Your Name"}
            </h1>
            <p style={{ color: "rgba(255,250,208,0.5)", fontSize: 13, margin: 0, fontFamily: "var(--font-mono)", letterSpacing: 1, lineHeight: 1.6 }}>
              {sessionLocked
                ? "NAMES LOCKED. EYES ON THE BIG SCREEN."
                : activeVoter && !isCeo
                  ? "NOWHERE TO HIDE NOW. WAIT FOR BEN TO START."
                  : "TAP YOUR NAME TO JOIN. NO TAKE-BACKS."}
            </p>
            <div style={{ marginTop: 16, display: "inline-flex", gap: 24, background: "rgba(0,17,255,0.08)", border: "1px solid rgba(0,17,255,0.25)", borderRadius: 6, padding: "10px 20px", fontSize: 13, fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
              <span style={{ color: "#8FA0FF", display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", background: "#0011FF", display: "inline-block" }} /><strong>{claimedCount}</strong> JOINED
              </span>
              <span style={{ color: "rgba(255,250,208,0.4)", display: "inline-flex", alignItems: "center", gap: 8 }}>
                <span style={{ width: 8, height: 8, borderRadius: "50%", border: "1px solid rgba(255,250,208,0.4)", display: "inline-block" }} /><strong>{voterOrder.length - claimedCount}</strong> UNCLAIMED
              </span>
            </div>
          </div>

          <div className="tk-name-grid" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 14, maxWidth: 860, margin: "0 auto" }}>
            {voterOrder.map((p) => {
              const claimed = claimedVoters.has(p);
              const lockedOut = sessionLocked && !claimed;
              const disabled = claimed || lockedOut;
              const i = people.indexOf(p);
              const color = AVATAR_COLORS[i % AVATAR_COLORS.length];
              const isCeoName = p === CEO_NAME;
              return (
                <button key={p} onClick={() => !disabled && requestVoting(p)} disabled={disabled}
                  style={{
                    background: disabled
                      ? "rgba(255,255,255,0.04)"
                      : isCeoName
                        ? "linear-gradient(135deg, rgba(255,250,208,0.16), rgba(255,250,208,0.06))"
                        : `linear-gradient(135deg, ${color}22, ${color}11)`,
                    border: claimed
                      ? isCeoName ? "1px solid rgba(255,250,208,0.5)" : "1px dashed rgba(0,17,255,0.4)"
                      : lockedOut ? "1px solid rgba(255,255,255,0.07)"
                      : isCeoName ? "1px solid rgba(255,250,208,0.6)" : `1px solid ${color}66`,
                    borderRadius: 6, padding: "18px 14px", cursor: disabled ? "default" : "pointer",
                    textAlign: "center", transition: "transform 0.15s, box-shadow 0.15s",
                    opacity: disabled ? (claimed ? 0.7 : 0.5) : 1, fontFamily: "inherit",
                    boxShadow: isCeoName && !disabled ? "0 0 20px rgba(255,250,208,0.15)" : "none",
                  }}
                  onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.transform = "translateY(-4px)"; }}
                  onMouseLeave={(e) => { e.currentTarget.style.transform = "translateY(0)"; }}
                >
                  <div style={{
                    width: 52, height: 52, borderRadius: "50%",
                    background: claimed
                      ? isCeoName ? "rgba(255,250,208,0.25)" : "rgba(0,17,255,0.2)"
                      : lockedOut ? "rgba(255,255,255,0.06)"
                      : isCeoName ? "#FFFAD0" : color,
                    display: "flex", alignItems: "center", justifyContent: "center",
                    margin: "0 auto 10px", fontSize: isCeoName ? 13 : 18, fontWeight: 900,
                    fontFamily: isCeoName ? "var(--font-mono)" : "var(--font-body)",
                    color: disabled ? (isCeoName && claimed ? "rgba(255,250,208,0.6)" : "rgba(255,255,255,0.3)") : "#000",
                    boxShadow: isCeoName && !disabled ? "0 4px 16px rgba(255,250,208,0.3)" : disabled ? "none" : `0 4px 16px ${color}66`,
                  }}>
                    {lockedOut ? "—" : isCeoName ? "CEO" : initials(p)}
                  </div>
                  <div style={{ color: isCeoName ? (disabled ? "rgba(255,250,208,0.5)" : "#FFFAD0") : (disabled ? "rgba(255,255,255,0.3)" : "#fff"), fontWeight: 700, fontSize: 14, fontFamily: "var(--font-body)" }}>
                    {p}{isCeoName ? " — CEO" : ""}
                  </div>
                  <div style={{ fontSize: 10, fontFamily: "var(--font-mono)", letterSpacing: 1, color: claimed ? (isCeoName ? "#FFFAD0" : "#8FA0FF") : lockedOut ? "#FF0202" : "rgba(255,250,208,0.35)", marginTop: 6, textTransform: "uppercase" }}>
                    {claimed ? (isCeoName ? "CEO Joined" : "Joined") : lockedOut ? "Locked out" : isCeoName ? "Tap to join (CEO)" : "Tap to join"}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Share link (CEO only) */}
          {isCeo && sessionId && (
            <div style={{ maxWidth: 860, margin: "20px auto", ...S.card("rgba(0,17,255,0.06)"), display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <span style={{ color: "#8FA0FF", fontWeight: 700, fontSize: 12, fontFamily: "var(--font-mono)", letterSpacing: 1, textTransform: "uppercase" }}>Share link with voters</span>
              <code style={{ flex: 1, background: "rgba(0,0,0,0.3)", borderRadius: 4, padding: "8px 12px", color: "#FFFAD0", fontSize: 13, wordBreak: "break-all", cursor: "pointer", fontFamily: "var(--font-mono)" }}
                onClick={() => navigator.clipboard.writeText(window.location.href)} title="Click to copy">
                {window.location.href}
              </code>
              <button onClick={() => navigator.clipboard.writeText(window.location.href)}
                style={{ ...S.btn("rgba(0,17,255,0.3)", "#fff"), padding: "8px 16px", fontSize: 13 }}>Copy</button>
            </div>
          )}

          {/* CEO hint to claim first */}
          {isCeo && !activeVoter && !sessionLocked && (
            <div style={{ textAlign: "center", marginTop: 20 }}>
              <p style={{ color: "#FFFAD0", fontSize: 12, fontWeight: 700, fontFamily: "var(--font-mono)", letterSpacing: 1, textTransform: "uppercase" }}>
                Claim your own name first, then lock names &amp; spin the wheel
              </p>
            </div>
          )}

          {canResume && (
            <div style={{ textAlign: "center", marginTop: 20, display: "flex", gap: 12, justifyContent: "center", flexWrap: "wrap" }}>
              <button onClick={() => resumeIntro(false)} style={{ ...S.btn(), fontSize: 16, padding: "16px 36px" }}>
                Continue to Prizes
              </button>
              <button onClick={() => resumeIntro(true)} style={{ ...S.btn("rgba(255,250,208,0.08)"), fontSize: 16, padding: "16px 36px" }}>
                Skip to the Wheel
              </button>
            </div>
          )}

          {/* CEO Lock & Reveal Prizes button */}
          {canLock && (
            <div style={{ textAlign: "center", marginTop: 20 }}>
              <button onClick={lockNamesAndRevealPrizes}
                style={{ ...S.btn(), fontSize: 18, padding: "18px 48px", boxShadow: "0 6px 32px rgba(0,17,255,0.4)", animation: "pulse 2s ease-in-out infinite" }}>
                Lock Names &amp; Reveal Prizes ({claimedCount} joined)
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ═══════════════════════════════════════════════════════════════
     PHASE: PRIZES — One prize per screen, third place up to first, then the
     surprise for everyone else. Each one: scratch the foil, the countdown
     takes over the screen, then the prize fills it.
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "prizes") {
    const step = PRIZE_STEPS[prizeStep];
    const stage = {
      position: "relative",
      zIndex: 1,
      minHeight: "100vh",
      boxSizing: "border-box",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      gap: "clamp(12px, 2.4vh, 30px)",
      padding: "clamp(28px, 6vh, 56px) 24px clamp(20px, 4vh, 40px)", // sized off the height so each screen fits a laptop
      textAlign: "center",
    };
    const tag = { fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: "clamp(14px, 2.2vw, 30px)", letterSpacing: "0.4em", textTransform: "uppercase" };
    const cta = { ...S.btn(), fontSize: 18, padding: "18px 44px", boxShadow: "0 8px 40px rgba(0,17,255,0.45)" };
    const shell = (children) => (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <Confetti active={confetti} />
        <UnicornCelebration active={unicorns} />
        {children}
      </div>
    );

    // After the last reveal: everything on one screen, then on to the wheel.
    if (!step) {
      return shell(
        <div style={stage}>
          <TechTag color="#FF0202">The Bribes 😈</TechTag>
          <h1 style={{ ...S.title, fontSize: "clamp(34px, min(6vw, 9vh), 72px)", margin: 0 }}>What You're Playing For</h1>
          {/* Podium order: second, first (bigger), third. */}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "center", gap: "16px clamp(20px, 4vw, 64px)" }}>
            {[2, 1, 3].map((rank) => {
              const pz = PRIZES[rank];
              const big = rank === 1;
              return (
                <div key={rank} style={{ width: big ? "min(400px, 90vw)" : "min(300px, 90vw)", display: "flex", flexDirection: "column", alignItems: "center", gap: "clamp(4px, 0.9vh, 8px)" }}>
                  <PrizeArt rank={rank} height={big ? "clamp(90px, 21vh, 220px)" : "clamp(70px, 15vh, 160px)"} />
                  <div style={{ ...tag, fontSize: "clamp(11px, 1.3vw, 18px)", color: big ? "#FFD700" : "#8FA0FF" }}>{pz.place}</div>
                  <div style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: big ? "clamp(24px, min(3.3vw, 5.2vh), 50px)" : "clamp(20px, min(2.6vw, 4.2vh), 38px)", lineHeight: 1.05, color: "#FFFAD0" }}>{pz.title}</div>
                  <div style={{ fontFamily: "var(--font-mono)", fontSize: "clamp(10px, 1.1vw, 14px)", letterSpacing: 2, color: "rgba(255,250,208,0.55)", textTransform: "uppercase" }}>{pz.cap}</div>
                </div>
              );
            })}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap", justifyContent: "center" }}>
            {SHIRT_IMAGES.map((img) => (
              <img key={img.side} src={img.src} alt={img.alt} style={{ height: "clamp(64px, 11vh, 120px)", aspectRatio: "1 / 1", objectFit: "contain", background: "#fff", borderRadius: 6 }} />
            ))}
            <div style={{ textAlign: "left" }}>
              <div style={{ ...tag, fontSize: "clamp(12px, 1.5vw, 20px)", color: "#02FF06" }}>Everyone Else</div>
              <div style={{ fontFamily: "var(--font-display)", fontSize: "clamp(20px, 2.6vw, 38px)", color: "#FFFAD0" }}>{SHIRT_PRIZE}</div>
            </div>
          </div>
          <button onClick={startSpinFromPrizes} style={{ ...cta, fontSize: 20, padding: "20px 56px", animation: "pulse 2s ease-in-out infinite" }}>
            Let's Spin the Wheel
          </button>
        </div>
      );
    }

    const prize = step.rank ? PRIZES[step.rank] : null;
    const color = prize ? (step.rank === 1 ? "#FFD700" : prize.color) : "#02FF06";
    const startCount = () => {
      if (prizeStage === "sealed") setPrizeStage("count");
    };
    const nextPrize = () => {
      setPrizeStep(prizeStep + 1);
      setPrizeStage("sealed");
    };

    return shell(
      <>
        {prizeStage === "count" && (
          <BigCountdown
            key={step.key}
            label={step.tease}
            color={color}
            onComplete={() => {
              setPrizeStage("shown");
              celebrate(step.rank === 1 ? 10000 : 5500, step.rank === 1);
            }}
          />
        )}
        {prizeStage === "shown" && <div key={step.key} className="tk-flash" />}

        <div style={stage}>
          <div aria-label={`Prize ${prizeStep + 1} of ${PRIZE_STEPS.length}`} style={{ display: "flex", gap: 10 }}>
            {PRIZE_STEPS.map((p, i) => (
              <div key={p.key} style={{ width: 34, height: 4, background: i < prizeStep || (i === prizeStep && prizeStage === "shown") ? "#FFFAD0" : i === prizeStep ? color : "rgba(255,250,208,0.18)" }} />
            ))}
          </div>

          {prizeStage !== "shown" ? (
            <>
              <div style={{ ...tag, color }}>{step.tag}</div>
              <h1 style={{ ...S.title, fontSize: "clamp(38px, min(7vw, 11vh), 104px)", lineHeight: 1, margin: 0 }}>{step.question}</h1>
              {step.sub && (
                <p style={{ color: "rgba(255,250,208,0.6)", fontSize: "clamp(15px, 1.8vw, 24px)", margin: 0 }}>{step.sub}</p>
              )}
              <div style={{ width: "min(980px, 100%, 100vh)", borderRadius: 8, overflow: "hidden", border: `2px solid ${color}`, boxShadow: `0 0 70px ${color}55`, animation: "pulse 2.4s ease-in-out infinite" }}>
                <ScratchCard
                  key={step.key}
                  big
                  width={1000}
                  height={380}
                  color={step.foil}
                  label={step.tag.toUpperCase()}
                  doneAt={PRIZE_SCRATCH_AT}
                  disabled={prizeStage !== "sealed"}
                  under={<span style={{ fontFamily: "var(--font-display)", fontSize: "clamp(90px, 18vw, 260px)", letterSpacing: 0, color: "rgba(255,250,208,0.5)" }}>?</span>}
                  onComplete={startCount}
                />
              </div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: "clamp(11px, 1.3vw, 16px)", letterSpacing: "0.3em", color: "rgba(255,250,208,0.5)", textTransform: "uppercase" }}>
                Scratch it off. Keep going.
              </div>
              <button type="button" onClick={startCount} style={{ ...liveBtn("transparent", "rgba(255,250,208,0.45)"), fontSize: 11 }}>
                Reveal without scratching
              </button>
            </>
          ) : (
            <div key={step.key} className="tk-shake" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "clamp(8px, 2vh, 26px)", width: "100%" }}>
              <div style={{ ...tag, color }}>{prize ? `${prize.place} wins` : "Everyone else wins"}</div>
              {prize ? (
                <>
                  <PrizeArt rank={step.rank} height="clamp(110px, 26vh, 300px)" />
                  <div
                    className="tk-prize-slam"
                    style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: `clamp(36px, min(${Math.min(8, 150 / prize.title.length).toFixed(2)}vw, 12vh), 128px)`, lineHeight: 1, letterSpacing: "-0.02em", maxWidth: "100%", textWrap: "balance", color: "#FFFAD0", textShadow: `0 0 80px ${color}` }}
                  >
                    {prize.title}
                  </div>
                  <p style={{ margin: 0, maxWidth: 1000, textWrap: "balance", color: "rgba(255,250,208,0.85)", fontSize: "clamp(16px, min(2.1vw, 3.4vh), 28px)", lineHeight: 1.3 }}>
                    {prize.line}
                  </p>
                  <div className="tk-fade-late" style={{ animationDelay: "1.2s", display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 8, maxWidth: 1100 }}>
                    {prize.perks.map((perk) => (
                      <span key={perk} style={{ fontFamily: "var(--font-mono)", fontWeight: 700, fontSize: "clamp(10px, 1.15vw, 14px)", letterSpacing: 1, textTransform: "uppercase", color: "#FFFAD0", border: "1px solid rgba(255,250,208,0.35)", background: "rgba(255,250,208,0.06)", borderRadius: 4, padding: "6px 12px" }}>
                        {perk}
                      </span>
                    ))}
                  </div>
                  <div className="tk-fade-late" style={{ animationDelay: "1.9s", fontFamily: "var(--font-display)", fontStyle: "italic", fontSize: "clamp(15px, min(1.8vw, 3vh), 24px)", color: "rgba(255,250,208,0.6)" }}>
                    {prize.quip}
                  </div>
                </>
              ) : (
                <div className="tk-prize-slam" style={{ width: "100%" }}>
                  <div style={{ width: "min(860px, 100%, 76vh)", margin: "0 auto" }}>
                    <ShirtReveal />
                  </div>
                  <div style={{ ...S.title, fontSize: "clamp(30px, min(5vw, 8vh), 64px)", marginTop: 14 }}>{SHIRT_PRIZE}</div>
                  <p style={{ color: "rgba(255,250,208,0.6)", fontSize: "clamp(14px, 1.6vw, 20px)", margin: "10px 0 0" }}>
                    For everyone outside the top three. You showed up. Here is a shirt that says so.
                  </p>
                </div>
              )}
              <button onClick={nextPrize} className="tk-fade-late" style={{ ...cta, marginTop: 6 }}>{step.next}</button>
            </div>
          )}
        </div>
      </>
    );
  }

  /* ═══════════════════════════════════════════════════════════════
     PHASE: SPIN — Wheel determines presentation order (CEO only)
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "spin") {
    const wheelFirst = [...claimedVoters].filter(goesFirst);
    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <div className="tk-page" style={{ ...S.page, textAlign: "center" }}>
          <div style={{ marginBottom: 32 }}>
            <div style={{ marginBottom: 14 }}><TechTag color="#FF4800">No Volunteers Needed</TechTag></div>
            <h1 style={{ ...S.title, fontSize: "clamp(34px, 7vw, 52px)", margin: 0 }}>
              The Wheel of Misfortune
            </h1>
            <p style={{ color: "rgba(255,250,208,0.45)", fontSize: 13, margin: "10px 0 0", fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
              {wheelFirst.length > 0
                ? `${wheelFirst.join(" & ").toUpperCase()} GOES FIRST. THE WHEEL PICKS EVERYONE AFTER. NO SWAPS.`
                : "IT PICKS WHO GOES NEXT. NO SWAPS. NO MERCY."}
            </p>
          </div>
          {/* The host is on the wheel too: he pitches like everyone else. */}
          <SpinWheel names={[...claimedVoters].filter((n) => !goesFirst(n))} first={wheelFirst} onComplete={onWheelComplete} />
        </div>
      </div>
    );
  }

  /* ═══════════════════════════════════════════════════════════════
     PHASE: VOTING — One candidate at a time, everyone votes together
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "voting" && currentCandidate && activeVoter) {
    const candidateColor = AVATAR_COLORS[people.indexOf(currentCandidate) % AVATAR_COLORS.length] || "#FFFAD0";
    const voterColor = AVATAR_COLORS[people.indexOf(activeVoter) % AVATAR_COLORS.length] || "#888";
    // Nobody scores their own pitch, the host included.
    const isSelf = activeVoter === currentCandidate;
    const livePanel = (
      <LivePanel
        live={liveForRound}
        cfg={isCeo ? timerCfg : normalizeTimerCfg(liveForRound)}
        isHost={isCeo}
        online={liveOnline}
        me={activeVoter}
        canRaise={!isCeo && !isSelf}
        handUp={wantHand ?? myHandShown}
        onAction={hostApply}
        onToggleHand={toggleHand}
        onCfg={updateTimerCfg}
      />
    );

    if (isSelf || myVoteSubmitted) {
      const pendingList = expectedVoters.filter((p) => !roundVotedNames.has(p));

      return (
        <div style={S.root}>
          <StarBg />
        {ceoResetBtn}
          <div className="tk-page" style={{ ...S.page, maxWidth: 680, margin: "0 auto" }}>
            <div style={{ textAlign: "center", marginBottom: 24 }}>
              <div style={{ marginBottom: 14 }}>
                <TechTag color={isSelf ? "#FFFAD0" : "#02FF06"}>{isSelf ? "Now Presenting — You" : "Vote Recorded"}</TechTag>
              </div>
              <h2 style={{ ...S.title, fontSize: "clamp(28px, 7vw, 38px)", margin: "4px 0 0" }}>
                {isSelf ? `It's your turn, ${activeVoter}` : "Vote Locked In"}
              </h2>
              <p style={{ color: "rgba(255,250,208,0.5)", fontSize: 13, margin: "8px 0 0", fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
                {isSelf
                  ? "EVERYONE IS JUDGING YOU RIGHT NOW. SMILE."
                  : "NO TAKE-BACKS. WAITING ON EVERYONE ELSE…"}
              </p>
              <div style={{ color: "rgba(255,250,208,0.25)", fontSize: 11, marginTop: 8, fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
                ROUND {currentRound + 1} / {presentationOrder.length} · RATING: {currentCandidate}
              </div>
            </div>

            {livePanel}

            {/* Progress bar */}
            <div style={{ width: "100%", background: "rgba(255,255,255,0.08)", borderRadius: 0, height: 8, overflow: "hidden", marginBottom: 8 }}>
              <div style={{ width: `${totalVoters > 0 ? (roundVoteCount / totalVoters) * 100 : 0}%`, height: "100%", background: allRoundVotesIn ? "#02FF06" : "#0011FF", borderRadius: 0, transition: "width 0.5s ease" }} />
            </div>
            <div style={{ textAlign: "center", color: "rgba(255,250,208,0.4)", fontSize: 12, marginBottom: 20, fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
              {roundVoteCount} OF {totalVoters} VOTED
            </div>

            {/* CEO: Voter status panel */}
            {isCeo && (
              <div style={{ ...S.card("rgba(255,255,255,0.04)"), marginBottom: 20 }}>
                <span style={S.label}>Voter Status</span>
                <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 240, overflowY: "auto" }}>
                  {expectedVoters.map((name) => {
                    const voted = roundVotedNames.has(name);
                    const isCeoVoter = name === CEO_NAME;
                    return (
                      <div key={name} style={{
                        display: "flex", alignItems: "center", justifyContent: "space-between",
                        padding: "6px 12px", borderRadius: 4,
                        background: voted ? "rgba(0,17,255,0.1)" : "rgba(255,255,255,0.03)",
                        border: `1px solid ${voted ? "rgba(0,17,255,0.3)" : "rgba(255,250,208,0.1)"}`,
                      }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <div style={{
                            width: 28, height: 28, borderRadius: "50%",
                            background: isCeoVoter ? "#FFFAD0" : AVATAR_COLORS[people.indexOf(name) % AVATAR_COLORS.length],
                            display: "flex", alignItems: "center", justifyContent: "center",
                            fontSize: isCeoVoter ? 8 : 9, fontWeight: 900, color: "#000",
                            fontFamily: isCeoVoter ? "var(--font-mono)" : "var(--font-body)",
                          }}>{isCeoVoter ? "CEO" : initials(name)}</div>
                          <span style={{ color: voted ? "#8FA0FF" : "rgba(255,250,208,0.5)", fontWeight: 600, fontSize: 13 }}>
                            {name}{isCeoVoter ? " (CEO)" : ""}
                          </span>
                        </div>
                        <span style={{ fontSize: 10, fontWeight: 700, color: voted ? "#8FA0FF" : "rgba(255,250,208,0.4)", fontFamily: "var(--font-mono)", letterSpacing: 1, textTransform: "uppercase" }}>
                          {voted ? "Voted" : "Waiting"}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {pendingList.length > 0 && (
                  <div style={{ marginTop: 10, fontSize: 12, color: "rgba(255,255,255,0.3)" }}>
                    Still waiting on: {pendingList.join(", ")}
                  </div>
                )}
              </div>
            )}

            {/* CEO controls */}
            {isCeo && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {allRoundVotesIn ? (
                  <div style={{ ...S.card("rgba(2,255,6,0.06)"), border: "1px solid rgba(2,255,6,0.3)", textAlign: "center" }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#02FF06", marginBottom: 10, fontFamily: "var(--font-mono)", letterSpacing: 2, textTransform: "uppercase" }}>All Votes Are In</div>
                    <button
                      onClick={() => (isLastRound ? calculateAndReveal() : advanceRound())}
                      disabled={tallying}
                      style={{ ...S.btn(), fontSize: 16, padding: "14px 40px", animation: tallying ? "none" : "pulse 2s ease-in-out infinite", opacity: tallying ? 0.6 : 1 }}
                    >
                      {tallying ? "Counting the votes…" : isLastRound ? "See Results" : `Next: ${presentationOrder[currentRound + 1]}`}
                    </button>
                  </div>
                ) : (
                  <div style={{ ...S.card("rgba(255,255,255,0.03)"), textAlign: "center" }}>
                    <div style={{ fontSize: 12, color: "rgba(255,250,208,0.4)", marginBottom: 10, fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
                      Move on with {roundVoteCount} of {totalVoters} votes?
                    </div>
                    <button
                      onClick={() => {
                        if (!window.confirm(`Only ${roundVoteCount} of ${totalVoters} have voted. Move on anyway? Missing votes won't count for this candidate.`)) return;
                        if (isLastRound) calculateAndReveal();
                        else advanceRound();
                      }}
                      style={{ ...S.btn("rgba(255,2,2,0.15)", "#FF0202"), fontSize: 13, padding: "10px 28px" }}
                    >
                      {tallying ? "Counting the votes…" : `Force ${isLastRound ? "Results" : "Next"} (${pendingList.length} missing)`}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      );
    }

    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <div className="tk-page" style={S.page}>
          {/* Top bar */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24, flexWrap: "wrap", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ width: 44, height: 44, borderRadius: "50%", background: voterColor, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, fontWeight: 900, color: "#000" }}>
                {activeVoter ? initials(activeVoter) : "?"}
              </div>
              <div>
                <div style={{ color: "#FFFAD0", fontWeight: 700, fontSize: 16 }}>{activeVoter}{isCeo ? " · CEO" : ""}</div>
                <div style={{ color: "rgba(255,250,208,0.4)", fontSize: 11, fontFamily: "var(--font-mono)", letterSpacing: 1, textTransform: "uppercase" }}>
                  Round {currentRound + 1} / {presentationOrder.length} · Confidential
                </div>
              </div>
            </div>
            {/* Round progress dots */}
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              {presentationOrder.map((p, i) => (
                <div key={p} style={{
                  width: 20, height: 20, borderRadius: "50%",
                  background: i === currentRound ? candidateColor : i < currentRound ? "rgba(0,17,255,0.6)" : "rgba(255,255,255,0.08)",
                  border: i === currentRound ? "2px solid #FFFAD0" : "1px solid rgba(255,250,208,0.12)",
                  fontSize: 8, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "center",
                  fontFamily: "var(--font-mono)",
                  color: i === currentRound ? "#000" : "rgba(255,250,208,0.4)",
                }} title={p}>{i < currentRound ? "" : i + 1}</div>
              ))}
            </div>
          </div>

          {/* CEO live vote count */}
          {isCeo && (
            <div style={{ marginBottom: 20, background: "rgba(0,17,255,0.08)", border: "1px solid rgba(0,17,255,0.25)", borderRadius: 6, padding: "10px 18px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <span style={{ color: "#8FA0FF", fontWeight: 700, fontSize: 12, fontFamily: "var(--font-mono)", letterSpacing: 1.5, textTransform: "uppercase" }}>
                Live · {roundVoteCount} of {totalVoters} voted
              </span>
              <div style={{ width: 200, background: "rgba(255,255,255,0.08)", borderRadius: 0, height: 6, overflow: "hidden" }}>
                <div style={{ width: `${totalVoters > 0 ? (roundVoteCount / totalVoters) * 100 : 0}%`, height: "100%", background: allRoundVotesIn ? "#02FF06" : "#0011FF", borderRadius: 0, transition: "width 0.5s ease" }} />
              </div>
            </div>
          )}

          {livePanel}

          <div className="tk-vote-grid" style={{ display: "grid", gridTemplateColumns: "1fr 360px", gap: 24, alignItems: "start" }}>
            {/* LEFT: Scoring card */}
            <div className="tk-vote-card" style={{ ...S.card(), minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "10px 16px", marginBottom: 28, paddingBottom: 20, borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
                <div style={{ width: 64, height: 64, borderRadius: "50%", background: candidateColor, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, fontWeight: 900, color: "#000", boxShadow: `0 6px 24px ${candidateColor}55`, flexShrink: 0 }}>
                  {initials(currentCandidate)}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ color: "#8FA0FF", fontSize: 11, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", fontFamily: "var(--font-mono)" }}>Now Rating</div>
                  <div style={{ color: "#FFFAD0", fontWeight: 500, fontSize: 30, lineHeight: 1.1, fontFamily: "var(--font-display)" }}>{currentCandidate}</div>
                </div>
                <div style={{ marginLeft: "auto", textAlign: "right" }}>
                  <div style={{ color: "rgba(255,250,208,0.3)", fontSize: 10, fontFamily: "var(--font-mono)", letterSpacing: 1, textTransform: "uppercase" }}>Your score</div>
                  <div style={{ fontSize: 36, fontWeight: 700, fontFamily: "var(--font-mono)", color: roundTotal >= 20 ? "#02FF06" : roundTotal >= 12 ? "#FFFAD0" : "#8FA0FF" }}>
                    {roundTotal}<span style={{ fontSize: 16, color: "rgba(255,250,208,0.3)", fontWeight: 400 }}>/25</span>
                  </div>
                </div>
              </div>

              {CATEGORIES.map((cat) => {
                const val = roundScores[cat.id];
                return (
                  <div key={cat.id} style={{ marginBottom: 24 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 10 }}>
                      <div style={{ minWidth: 0 }}>
                        <span style={{ fontSize: 12, marginRight: 8, fontFamily: "var(--font-mono)", color: "#8FA0FF", fontWeight: 700 }}>{cat.icon}</span>
                        <strong style={{ color: "#FFFAD0", fontSize: 15 }}>{cat.name}</strong>
                        <div style={{ fontSize: 12, color: "rgba(255,250,208,0.4)", marginTop: 2 }}>{cat.desc}</div>
                      </div>
                      <div style={{
                        width: 44, height: 44, borderRadius: 12, flexShrink: 0,
                        background: val ? `linear-gradient(135deg, ${AVATAR_COLORS[((val - 1) * 4) % AVATAR_COLORS.length]}, ${AVATAR_COLORS[(val * 3) % AVATAR_COLORS.length]})` : "rgba(255,255,255,0.1)",
                        display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, fontWeight: 900,
                        color: val ? "#000" : "rgba(255,255,255,0.2)", border: val ? "none" : "1px solid rgba(255,255,255,0.15)",
                      }}>{val ?? "?"}</div>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button key={n} onClick={() => setScore(cat.id, n)} aria-label={`${cat.name}: ${n} out of 5`} aria-pressed={val === n} style={{
                          flex: 1, height: 48, borderRadius: 12, border: "none", cursor: "pointer", fontWeight: 900, fontSize: 16, fontFamily: "inherit",
                          background: val >= n ? `linear-gradient(135deg, ${AVATAR_COLORS[((val - 1) * 4) % AVATAR_COLORS.length]}, ${AVATAR_COLORS[(val * 3) % AVATAR_COLORS.length]})` : "rgba(255,255,255,0.07)",
                          color: val >= n ? "#000" : "rgba(255,255,255,0.3)", transition: "all 0.15s",
                          transform: val === n ? "scale(1.08)" : "scale(1)", boxShadow: val === n ? "0 4px 16px rgba(0,0,0,0.3)" : "none",
                        }}>{n}</button>
                      ))}
                    </div>
                    {/* What the chosen score means, so phones don't need the guide below */}
                    <div aria-live="polite" style={{ minHeight: 18, marginTop: 8, fontSize: 12, lineHeight: 1.4, color: val ? "#FFFAD0" : "rgba(255,250,208,0.3)" }}>
                      {val ? cat.rubric[val - 1] : "Tap a score to see what it means"}
                    </div>
                  </div>
                );
              })}

              <button
                onClick={() => { if (roundComplete && !submitting) submitRoundVote(); }}
                disabled={!roundComplete || submitting}
                style={{
                  ...S.btn(roundComplete ? "#0011FF" : "rgba(255,255,255,0.1)", roundComplete ? "#FFFAD0" : "rgba(255,255,255,0.3)"),
                  width: "100%", marginTop: 8, opacity: (roundComplete && !submitting) ? 1 : 0.5, cursor: (roundComplete && !submitting) ? "pointer" : "not-allowed",
                }}
              >
                {submitting ? "Submitting…" : `Submit Vote — ${currentCandidate}`}
              </button>
              {voteError && (
                <button
                  onClick={() => { if (!submitting) submitRoundVote(); }}
                  style={{
                    ...S.btn("#FF0202", "#fff"),
                    width: "100%", marginTop: 8,
                  }}
                >
                  {voteError}
                </button>
              )}
            </div>

            {/* RIGHT: Rubric sidebar */}
            <div className="tk-rubric-side" style={{ position: "sticky", top: 24, minWidth: 0 }}>
              <div style={S.card("rgba(255,255,255,0.05)")}>
                <span style={S.label}>Scoring Guide</span>
                <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                  {CATEGORIES.map((cat, ci) => (
                    <div key={cat.id} style={{ borderLeft: `2px solid ${AVATAR_COLORS[(ci * 4) % AVATAR_COLORS.length]}`, paddingLeft: 12 }}>
                      <div style={{ fontWeight: 700, color: "#FFFAD0", fontSize: 14, marginBottom: 4 }}><span style={{ fontFamily: "var(--font-mono)", color: "#0011FF", marginRight: 6 }}>{cat.icon}</span>{cat.name}</div>
                      <div style={{ fontSize: 12, color: "rgba(255,255,255,0.5)", marginBottom: 8 }}>{cat.guide}</div>
                      <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                        {cat.rubric.map((r, i) => (
                          <div key={i} style={{ fontSize: 11, color: "rgba(255,255,255,0.35)", lineHeight: 1.4 }}>{r}</div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  /* ═══════════════════════════════════════════════════════════════
     PHASE: RESULTS — Host scratches a card, it counts 3, 2, 1, then shows
     who placed there. One card at a time; nothing reveals on its own.
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "results") {
    const RANK_STYLES = [
      { bg: "linear-gradient(135deg, #FFFAD022, #FFFAD008)", border: "#FFFAD0", glow: "#FFFAD066", label: "01 — CHAMPION", labelColor: "#FFFAD0" },
      { bg: "linear-gradient(135deg, #0011FF22, #0011FF08)", border: "#0011FF", glow: "#0011FF66", label: "02 — RUNNER-UP", labelColor: "#8FA0FF" },
      { bg: "linear-gradient(135deg, #8FA0FF22, #8FA0FF08)", border: "#8FA0FF", glow: "#8FA0FF44", label: "03 — THIRD PLACE", labelColor: "#8FA0FF" },
    ];
    const LAST_STYLE = { bg: "rgba(255,2,2,0.08)", border: "rgba(255,2,2,0.5)", label: "LAST PLACE — DINNER IS SERVED", labelColor: "#FF0202" };
    const FOIL_BY_PRIZE = { 1: "gold", 2: "silver", 3: "bronze" };

    const revealedCount = revealed.filter(Boolean).length;
    const isLastIdx = (i) => i === results.length - 1 && results.length > 1;
    const leftOut = presentationOrder.filter((n) => !results.some((r) => r.name === n));

    // Prize places and last place count down on the whole screen, then get a
    // screen to themselves. Everyone else counts down inside their card.
    const counting = countingIdx !== -1 ? results[countingIdx] : null;
    const countingPrize = counting?.prizeRank ? PRIZES[counting.prizeRank] : null;
    const countingBig = !!counting && (!!countingPrize || isLastIdx(countingIdx));
    const splash = splashIdx !== -1 ? results[splashIdx] : null;
    const splashPrize = splash?.prizeRank ? PRIZES[splash.prizeRank] : null;
    const closeSplash = () => {
      const el = document.getElementById(`result-card-${splashIdx}`);
      setSplashIdx(-1);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    };

    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <Confetti active={confetti} />
        <UnicornCelebration active={unicorns} />
        <SadRain active={sadRain} />
        {countingBig && (
          <BigCountdown
            key={countingIdx}
            label={countingPrize ? `${countingPrize.place} · ${countingPrize.short} goes to…` : "And in last place…"}
            color={countingPrize ? RANK_STYLES[results[countingIdx].prizeRank - 1].labelColor : "#FF0202"}
            onComplete={() => revealSlot(countingIdx)}
          />
        )}
        {splash && (
          <PlaceSplash
            key={splash.name}
            tag={splashPrize ? splashPrize.place : "Last Place"}
            name={splash.name}
            color={splashPrize ? (splash.prizeRank === 1 ? "#FFD700" : RANK_STYLES[splash.prizeRank - 1].labelColor) : "#FF0202"}
            score={splash.total}
            prize={splashPrize}
            prizeRank={splash.prizeRank}
            quote={splashPrize ? null : SAD_QUOTES[splash.name.length % SAD_QUOTES.length]}
            penalty={splashPrize ? null : penalties[splash.name]}
            onClose={closeSplash}
          />
        )}
        <div className="tk-page" style={S.page}>
          <div style={{ textAlign: "center", marginBottom: 28 }}>
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
              <TenkaraLogo size={24} />
            </div>
            <div style={{ marginBottom: 12 }}><TechTag color="#FF0202">Votes Counted · No Appeals</TechTag></div>
            <h1 style={{ ...S.title, fontSize: "clamp(40px, 9vw, 64px)", margin: 0 }}>Judgment Day</h1>
            <p style={{ color: "rgba(255,250,208,0.55)", margin: "12px 0 0", fontSize: 13, fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
              {revealedCount === 0
                ? "SCRATCH A CARD, THEN 3, 2, 1. START FROM THE BOTTOM."
                : allRevealed
                  ? "THAT'S EVERYONE. NO APPEALS."
                  : `${revealedCount} OF ${results.length} REVEALED…`}
            </p>
            {leftOut.length > 0 && (
              <p style={{ color: "rgba(255,250,208,0.4)", margin: "8px 0 0", fontSize: 12 }}>
                Not ranked (nobody scored them): {leftOut.join(", ")}
              </p>
            )}
            {!allRevealed && (
              <button
                type="button"
                onClick={revealNext}
                disabled={countingIdx !== -1 || splashIdx !== -1}
                style={{ ...liveBtn("transparent", "rgba(255,250,208,0.6)"), marginTop: 14, opacity: countingIdx !== -1 ? 0.4 : 1 }}
              >
                Reveal next without scratching
              </button>
            )}
          </div>

          <div style={{ maxWidth: 800, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14 }}>
            {results.map((r, i) => {
              const isRev = revealed[i];
              const counting = countingIdx === i;
              const place = i + 1;
              const isLast = isLastIdx(i);
              const prize = r.prizeRank ? PRIZES[r.prizeRank] : null;
              const rs = r.prizeRank ? RANK_STYLES[r.prizeRank - 1] : isLast ? LAST_STYLE : null;
              const foil = FOIL_BY_PRIZE[r.prizeRank] || (isLast ? "red" : "blue");
              const foilLabel = prize
                ? `${prize.place.toUpperCase()} · ${prize.short.toUpperCase()}`
                : isLast
                  ? "LAST PLACE · THE PENALTY"
                  : `PLACE ${place}`;
              const personColor = AVATAR_COLORS[people.indexOf(r.name) % AVATAR_COLORS.length] || "#FFFAD0";

              return (
                <div
                  key={r.name}
                  id={`result-card-${i}`}
                  style={{
                    position: "relative",
                    borderRadius: 6,
                    overflow: "hidden",
                    border: `1px solid ${isRev && rs ? rs.border : "rgba(255,250,208,0.12)"}`,
                    background: isRev && rs ? rs.bg : "rgba(255,255,255,0.04)",
                    boxShadow: isRev && prize ? `0 0 32px ${rs.glow}` : "none",
                    transition: "border-color 0.6s ease, box-shadow 0.6s ease",
                  }}
                >
                  {!isRev && !counting && (
                    <ScratchCard
                      width={800}
                      height={100}
                      color={foil}
                      label={foilLabel}
                      disabled={countingIdx !== -1 || splashIdx !== -1}
                      onComplete={() => startReveal(i)}
                    />
                  )}

                  {counting && !countingBig && (
                    <CardCountdown stepMs={CARD_COUNT_MS} color="#FFFAD0" onComplete={() => revealSlot(i)} />
                  )}
                  {counting && countingBig && <div style={{ height: 100 }} />}

                  {isRev && (
                    <div style={{ padding: 20, animation: "bounceIn 0.7s ease" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
                        <div
                          style={{
                            width: 56,
                            height: 56,
                            borderRadius: "50%",
                            flexShrink: 0,
                            background: rs ? `linear-gradient(135deg, ${rs.border}44, ${rs.border}22)` : "rgba(255,255,255,0.06)",
                            border: `2px solid ${rs ? rs.border : "rgba(255,255,255,0.1)"}`,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: prize ? 20 : 16,
                            fontWeight: 700,
                            fontFamily: "var(--font-mono)",
                            color: rs ? rs.labelColor : "#888",
                          }}
                        >
                          {prize ? String(r.prizeRank).padStart(2, "0") : isLast ? "😈" : `#${place}`}
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: 12, flex: 1, minWidth: 0 }}>
                          <div
                            style={{
                              width: 44,
                              height: 44,
                              borderRadius: "50%",
                              background: personColor,
                              flexShrink: 0,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              fontSize: 14,
                              fontWeight: 900,
                              color: "#000",
                            }}
                          >
                            {initials(r.name)}
                          </div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ color: rs ? rs.labelColor : "#fff", fontWeight: 900, fontSize: 22 }}>{r.name}</div>
                            {rs && (
                              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1.5, color: rs.labelColor, opacity: 0.8, fontFamily: "var(--font-mono)" }}>
                                {rs.label}
                              </div>
                            )}
                            {r.skipped && (
                              <>
                                <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 1.5, color: "#FFD700", fontFamily: "var(--font-mono)", textTransform: "uppercase", marginTop: 2 }}>
                                  Scored {ordinal(r.naturalRank)} overall
                                </div>
                                <div style={{ fontSize: 11, color: "rgba(255,250,208,0.55)", marginTop: 2 }}>
                                  That's where the votes put {r.name}. Not taking a prize, so everyone below moved up.
                                </div>
                              </>
                            )}
                            {r.tied && (
                              <div style={{ fontSize: 11, color: "rgba(255,250,208,0.55)", marginTop: 2 }}>
                                Tied on points. Placed by average score: {r.avgTotal.toFixed(2)}
                              </div>
                            )}
                          </div>
                        </div>

                        <div style={{ textAlign: "right" }}>
                          <div style={{ fontSize: 38, fontWeight: 900, color: rs ? rs.labelColor : "#fff", lineHeight: 1 }}>{r.total}</div>
                          <div style={{ fontSize: 12, color: "rgba(255,255,255,0.3)" }}>/ 25 pts</div>
                        </div>
                      </div>

                      {/* Category breakdown: the median of everyone's votes, out of 5 */}
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 8, marginBottom: 14 }}>
                        {r.catBreakdown.map((cb) => (
                          <div key={cb.id} style={{ background: "rgba(255,255,255,0.04)", borderRadius: 4, padding: "8px 6px", textAlign: "center" }}>
                            <div style={{ fontSize: 12, marginBottom: 2, fontFamily: "var(--font-mono)", color: "#8FA0FF" }}>{cb.icon}</div>
                            <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginBottom: 4, lineHeight: 1.2 }}>{cb.name}</div>
                            <div style={{ fontSize: 18, fontWeight: 900, color: "#fff" }}>{cb.median}</div>
                            <div style={{ fontSize: 9, color: "rgba(255,255,255,0.2)" }}>/5</div>
                          </div>
                        ))}
                      </div>

                      {/* Who voted what (host only) */}
                      {isCeo && r.voterAudit && (
                        <details style={{ marginTop: 8, cursor: "pointer" }}>
                          <summary style={{ fontSize: 11, color: "rgba(255,255,255,0.3)", fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", listStyle: "none", textAlign: "center", padding: "6px 0" }}>
                            View individual votes ({r.voterAudit.length} voters)
                          </summary>
                          <div style={{ marginTop: 8, background: "rgba(0,0,0,0.2)", borderRadius: 4, padding: 12, maxHeight: 200, overflowY: "auto" }}>
                            {r.voterAudit.map((v) => {
                              const ink = v.isCeo ? "#FFFAD0" : "rgba(255,255,255,0.5)";
                              return (
                                <div key={v.name} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                                  <div style={{ width: 80, fontSize: 11, color: ink, fontWeight: v.isCeo ? 700 : 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.name}{v.isCeo ? " (CEO)" : ""}</div>
                                  {CATEGORIES.map((cat) => (
                                    <div key={cat.id} style={{ flex: 1, textAlign: "center", fontSize: 12, color: ink }}>{v.scores[cat.id] || "—"}</div>
                                  ))}
                                  <div style={{ width: 50, textAlign: "right", fontSize: 12, fontWeight: 700, color: ink }}>{v.total}</div>
                                </div>
                              );
                            })}
                            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
                              <div style={{ width: 80, fontSize: 11, fontWeight: 700, color: "#8FA0FF" }}>Median</div>
                              {r.catBreakdown.map((cb) => (
                                <div key={cb.id} style={{ flex: 1, textAlign: "center", fontSize: 12, fontWeight: 700, color: "#8FA0FF" }}>{cb.median}</div>
                              ))}
                              <div style={{ width: 50, textAlign: "right", fontSize: 12, fontWeight: 800, color: "#8FA0FF" }}>{r.total}</div>
                            </div>
                            <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0 0", marginTop: 4 }}>
                              <div style={{ width: 80, fontSize: 9, color: "rgba(255,255,255,0.2)" }}>VOTER</div>
                              {CATEGORIES.map((cat) => (
                                <div key={cat.id} style={{ flex: 1, textAlign: "center", fontSize: 9, color: "rgba(255,255,255,0.2)" }}>{cat.icon}</div>
                              ))}
                              <div style={{ width: 50, textAlign: "right", fontSize: 9, color: "rgba(255,255,255,0.2)" }}>TOTAL</div>
                            </div>
                          </div>
                        </details>
                      )}

                      {isLast && (
                        <div style={{ marginTop: 14, textAlign: "center", padding: "16px 20px", background: "rgba(255,2,2,0.07)", borderRadius: 6, border: "1px solid rgba(255,2,2,0.25)" }}>
                          <div style={{ fontSize: 11, marginBottom: 8, animation: "sadDrip 2s ease-in-out infinite", fontFamily: "var(--font-mono)", letterSpacing: 3, color: "#FF0202", textTransform: "uppercase" }}>
                            Dinner is served
                          </div>
                          <div style={{ fontSize: 16, color: "#FFFAD0", fontStyle: "italic", fontFamily: "var(--font-display)" }}>
                            {SAD_QUOTES[r.name.length % SAD_QUOTES.length]}
                          </div>
                          {penalties[r.name] ? (
                            <div style={{ marginTop: 14, padding: "16px 18px", background: "rgba(255,2,2,0.12)", border: "2px solid rgba(255,2,2,0.5)", borderRadius: 6, animation: "bounceIn 0.8s ease 0.6s backwards" }}>
                              <div style={{ fontFamily: "var(--font-mono)", fontSize: 11, fontWeight: 700, letterSpacing: 3, color: "#FF0202", textTransform: "uppercase", marginBottom: 6 }}>
                                {r.name} must eat
                              </div>
                              <div style={{ fontFamily: "var(--font-display)", fontSize: 26, color: "#FFFAD0", lineHeight: 1.25 }}>
                                {penalties[r.name]}
                              </div>
                            </div>
                          ) : (
                            isCeo && (
                              <PenaltyInput
                                name={r.name}
                                onSave={(text) => setPenalties((prev) => ({ ...prev, [r.name]: text }))}
                              />
                            )
                          )}
                        </div>
                      )}

                      <div
                        style={{
                          marginTop: 14,
                          textAlign: "center",
                          padding: prize ? "14px 16px" : "10px 16px",
                          borderRadius: 6,
                          border: `1px solid ${prize ? "rgba(255,250,208,0.4)" : "rgba(255,250,208,0.12)"}`,
                          background: prize ? "rgba(255,250,208,0.07)" : "transparent",
                        }}
                      >
                        <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, fontWeight: 700, letterSpacing: 2, color: "rgba(255,250,208,0.5)", textTransform: "uppercase", marginBottom: 4 }}>
                          {prize ? `${prize.place} wins` : "Takes home"}
                        </div>
                        <div style={{ fontFamily: "var(--font-display)", fontWeight: 500, color: "#FFFAD0", lineHeight: 1.1, fontSize: r.prizeRank === 1 ? 38 : prize ? 30 : 16 }}>
                          {prize ? prize.title : SHIRT_PRIZE}
                        </div>
                        {prize && (
                          <>
                            <div style={{ fontSize: 13, color: "rgba(255,250,208,0.75)", marginTop: 6 }}>{prize.line}</div>
                            <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, letterSpacing: 1, color: "rgba(255,250,208,0.5)", textTransform: "uppercase", marginTop: 6 }}>
                              {prize.perks.join(" · ")}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {allRevealed && isCeo && (
            <div style={{ textAlign: "center", marginTop: 40 }}>
              <button onClick={resetShow} style={{ ...S.btn(), fontSize: 14, padding: "14px 36px" }}>
                New Show
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  /* ═══════════════════════════════════════════════════════════════
     PHASE: VOTER DONE — Thank you screen for non-CEO voters
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "voter-done")
    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <div
          className="tk-page"
          style={{
            ...S.page,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            minHeight: "80vh",
            flexDirection: "column",
            gap: 20,
            textAlign: "center",
          }}
        >
          <TenkaraLogo size={40} />
          <div><TechTag color="#FF0202">Ballots Sealed · No Take-Backs</TechTag></div>
          <h1 style={{ ...S.title, fontSize: "clamp(32px, 8vw, 44px)", margin: 0 }}>
            The Votes Are In
          </h1>
          <p
            style={{
              color: "rgba(255,250,208,0.5)",
              fontSize: 13,
              maxWidth: 420,
              lineHeight: 1.7,
              margin: 0,
              fontFamily: "var(--font-mono)",
              letterSpacing: 1,
              textTransform: "uppercase",
            }}
          >
            Nothing you can do about it now.
            <br />
            Eyes on the big screen. Ben is about to scratch off the results.
          </p>
          <div
            style={{
              marginTop: 12,
              fontFamily: "var(--font-mono)",
              fontSize: 24,
              fontWeight: 700,
              letterSpacing: 6,
              color: "#0011FF",
              animation: "tkBlink 1.4s steps(1) infinite",
            }}
          >
            &gt;&gt;&gt;&gt;&gt;&gt;&gt;
          </div>
        </div>
      </div>
    );

  return null;
}
