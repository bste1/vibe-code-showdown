import { useState, useEffect, useRef, useCallback } from "react";
import { supabase, fetchAllRows, withRetry } from "./supabase";
import { computeResults } from "./scoring";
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
  "Andrea",
  "Andrew",
  "David",
  "JR",
  "Jonah",
  "Mildred",
  "Sam",
  "Sandra",
  "Taylor",
  "Arron",
  "Don",
  "Drixter",
  "Evan",
  "Jennifer",
  "Mischa",
  "Paul",
  "Ren",
  "Rod",
  "Rosie",
];

const DEFAULT_PENALTIES = {
  "Sam": "3 Roasted Lizards (unflavored with skin still attached) + Cheesy part of yogurt",
  "Jonah": "1 lb of Blue Cheese",
  "Rosie": "1 Tarantula — cooked (unflavored, unfried, still hairy)",
  "David": "1 Tarantula — cooked (unflavored, unfried, still hairy)",
  "Evan": "1 lb of Fish Eyes with level 5 spice (served room temp)",
  "Andrew": "1 Tarantula (unflavored, unfried, still hairy), 1 lb of Blue Cheese, 3 Roasted Lizards, and 1 lb of Fish Eyes with level 5 spice",
  "Taylor": "2 XL raw purple onions",
  "Sandra": "1 Tarantula — cooked (unflavored, unfried, still hairy)",
  "Mischa": "1 Frog (boiled, unflavored, no sauce, not skinned)",
  "Andrea": "1 Frog (boiled, unflavored, no sauce, not skinned)",
  "Drixter": "Balut",
  "Paul": "Balut",
  "Mildred": "1 Frog (boiled, unflavored, no sauce, not skinned)",
};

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
  '"Every legend has a humble beginning… or something."',
  '"It\'s not losing, it\'s \'aggressive learning.\'"',
  '"On the bright side, someone had to go last."',
  '"First is just last backwards... wait, no."',
  '"The real treasure was the bugs we shipped along the way."',
];

// Cash for the top three. Everyone else takes home the shirt.
const PRIZES = {
  1: { place: "First Place", amount: "$5,000", color: "#FFFAD0" },
  2: { place: "Second Place", amount: "$2,500", color: "#2D4BFF" },
  3: { place: "Third Place", amount: "$1,000", color: "#8FA0FF" },
};
const SHIRT_PRIZE = "Participation Trophy T-Shirt";
const prizeForRank = (rank) => (PRIZES[rank] ? PRIZES[rank].amount : SHIRT_PRIZE);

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

/* ─── COUNTDOWN REVEAL (dramatic 3-2-1 with fizzle dissolve) ── */
function CountdownReveal({ onComplete, label }) {
  const [stage, setStage] = useState("label");
  const [num, setNum] = useState(3);
  const timerRef = useRef(null);
  const onCompleteRef = useRef(onComplete);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  });

  // Runs once per mount. The parent re-renders often (polling, confetti
  // switching off), and restarting on each render made the count jump back to 3.
  useEffect(() => {
    const seq = [
      () => setStage("counting"),
      () => setNum(3),
      1300,
      () => setNum(2),
      1300,
      () => setNum(1),
      1300,
      () => setStage("fizzle"),
      1100,
      () => onCompleteRef.current(),
    ];
    let i = 0;
    const next = () => {
      if (i >= seq.length) return;
      const step = seq[i];
      i++;
      if (typeof step === "function") { step(); next(); }
      else { timerRef.current = setTimeout(next, step); }
    };
    timerRef.current = setTimeout(next, 1200);
    return () => clearTimeout(timerRef.current);
  }, []);

  if (stage === "label") {
    return (
      <div style={{ padding: 60, textAlign: "center" }}>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 16, fontWeight: 700, letterSpacing: 4, color: "#FFFAD0", textTransform: "uppercase", animation: "tkBlink 1.2s ease-in-out infinite" }}>{label}</div>
      </div>
    );
  }

  if (stage === "fizzle") {
    return (
      <div style={{ position: "relative", padding: 60, textAlign: "center", overflow: "hidden" }}>
        <div style={{
          position: "absolute", inset: 0,
          background: "radial-gradient(circle, rgba(0,17,255,0.35) 0%, transparent 70%)",
          animation: "fireworkBurst 1s ease-out forwards",
        }} />
        <div style={{
          fontFamily: "var(--font-mono)",
          fontSize: 48, fontWeight: 700, letterSpacing: 10,
          background: "linear-gradient(90deg, #0011FF, #FFFAD0, #0011FF)",
          backgroundSize: "200%", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent",
          animation: "textShine 1s linear infinite",
          textShadow: "none",
        }}>REVEAL</div>
      </div>
    );
  }

  return (
    <div style={{ padding: 50, textAlign: "center", position: "relative" }}>
      <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700, letterSpacing: 4, color: "rgba(255,250,208,0.3)", textTransform: "uppercase", marginBottom: 16 }}>{label}</div>
      <div key={num} style={{
        fontFamily: "var(--font-mono)",
        fontSize: 160, fontWeight: 700, lineHeight: 1,
        color: "transparent",
        background: `linear-gradient(180deg, #FFFAD0, ${num === 1 ? "#0011FF" : num === 2 ? "#8FA0FF" : "#FFFAD0"})`,
        WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent",
        animation: "bounceIn 0.5s ease",
        filter: `drop-shadow(0 0 ${60 - num * 15}px rgba(0,17,255,${0.4 + (3 - num) * 0.2}))`,
      }}>{num}</div>
      <div style={{
        position: "absolute", inset: 0, pointerEvents: "none",
        background: `radial-gradient(circle, rgba(0,17,255,${0.05 + (3 - num) * 0.05}) 0%, transparent 60%)`,
      }} />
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

/* ─── TICKER (industrial signage marquee) ─────────────────────── */
function Ticker() {
  const seg =
    "TENKARA PROGRAMATHON 😈   //   DATA PROGRAMS FOR LABS, ENTERPRISES, FUNDS AND GOVERNMENTS   //   FIELD TESTED   //   ALL SYSTEMS ACTIVE   //   ";
  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        zIndex: 50,
        background: "#0011FF",
        borderBottom: "1px solid rgba(255,250,208,0.25)",
        overflow: "hidden",
        height: 28,
        display: "flex",
        alignItems: "center",
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          whiteSpace: "nowrap",
          fontFamily: "var(--font-mono)",
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: 2,
          color: "#FFFAD0",
          animation: "marquee 32s linear infinite",
        }}
      >
        {seg.repeat(6)}
      </div>
    </div>
  );
}

/* ─── STAR BG ───────────────────────────────────────────────────── */
function StarBg() {
  return (
    <>
      <Ticker />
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
        {/* Vertical wordmark watermark, left edge */}
        <div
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
          Automation Dept. — Field Tested — 2149821-083
        </div>
        {/* Corner registration / serial annotations */}
        <div
          style={{
            position: "absolute",
            top: 38,
            right: 16,
            fontFamily: "var(--font-mono)",
            fontSize: 10,
            letterSpacing: 1.5,
            color: "rgba(0,17,255,0.65)",
            textAlign: "right",
            lineHeight: 1.6,
          }}
        >
          STATUS: LIVE<br />
          V 2.40 · FIELD&nbsp;TESTED
        </div>
        <div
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
          EVERY VALUE HAS INTENT — NOTHING IS DECORATIVE
        </div>
        {/* Crop marks */}
        <div style={{ position: "absolute", top: 34, left: 12, width: 14, height: 14, borderLeft: "1px solid rgba(255,250,208,0.25)", borderTop: "1px solid rgba(255,250,208,0.25)" }} />
        <div style={{ position: "absolute", bottom: 12, right: 12, width: 14, height: 14, borderRight: "1px solid rgba(255,250,208,0.25)", borderBottom: "1px solid rgba(255,250,208,0.25)" }} />
      </div>
    </>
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
function LockScreen({ voterName, onUnlock }) {
  const [code, setCode] = useState("");
  const expected = voterName.split(" ")[0].toLowerCase();

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 100,
        background: "rgba(0,0,0,0.92)",
        backdropFilter: "blur(20px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
        gap: 24,
      }}
    >
      <TenkaraLogo size={28} />
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 3, color: "#0011FF" }}>CONFIDENTIAL — IDENTITY CHECK</span>
      <h2
        style={{
          color: "#FFFAD0",
          fontWeight: 500,
          fontSize: 28,
          fontFamily: "var(--font-display)",
        }}
      >
        Confidential Ballot
      </h2>
      <p
        style={{
          color: "rgba(255,255,255,0.5)",
          fontSize: 15,
          textAlign: "center",
          maxWidth: 360,
          lineHeight: 1.5,
          fontFamily: "'Trebuchet MS', sans-serif",
        }}
      >
        Your votes are private. Nobody can see your scores.
        <br />
        Type your <strong style={{ color: "#4ECDC4" }}>first name</strong> to
        confirm it's you.
      </p>
      <input
        autoFocus
        value={code}
        onChange={(e) => setCode(e.target.value)}
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            code.trim().toLowerCase() === expected
          )
            onUnlock();
        }}
        placeholder="Your first name…"
        style={{
          background: "rgba(255,255,255,0.08)",
          border: "2px solid rgba(255,255,255,0.2)",
          borderRadius: 14,
          padding: "14px 20px",
          color: "#fff",
          fontFamily: "'Trebuchet MS', sans-serif",
          fontSize: 18,
          textAlign: "center",
          width: 260,
          outline: "none",
        }}
      />
      <button
        onClick={() => {
          if (code.trim().toLowerCase() === expected) onUnlock();
        }}
        style={{
          background: "linear-gradient(135deg, #4ECDC4, #45B7D1)",
          color: "#000",
          border: "none",
          borderRadius: 14,
          padding: "12px 40px",
          fontWeight: 800,
          fontSize: 16,
          cursor: "pointer",
          fontFamily: "'Trebuchet MS', sans-serif",
        }}
      >
        Unlock &amp; Vote
      </button>
    </div>
  );
}

/* ─── SCRATCH CARD CANVAS ────────────────────────────────────── */
function ScratchCard({ width, height, onComplete, children, color = "gold" }) {
  const canvasRef = useRef(null);
  const isDrawing = useRef(false);
  const doneRef = useRef(false);

  const palette = {
    gold: { c1: "#b8860b", c2: "#ffd700", c3: "#daa520", sparkle: "#fff8dc" },
    silver: { c1: "#708090", c2: "#c0c0c0", c3: "#a9a9a9", sparkle: "#f0f0f0" },
    bronze: { c1: "#8b4513", c2: "#cd7f32", c3: "#a0522d", sparkle: "#ffe4c4" },
  };
  const pal = palette[color] || palette.gold;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    canvas.width = width;
    canvas.height = height;

    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, pal.c1);
    grad.addColorStop(0.3, pal.c2);
    grad.addColorStop(0.5, pal.c3);
    grad.addColorStop(0.7, pal.c2);
    grad.addColorStop(1, pal.c1);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    for (let i = 0; i < 80; i++) {
      const x = Math.random() * width;
      const y = Math.random() * height;
      const r = Math.random() * 3 + 1;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.4 + 0.1})`;
      ctx.fill();
    }

    ctx.fillStyle = "rgba(255,255,255,0.25)";
    ctx.font = `bold ${Math.min(20, width / 22)}px "Space Mono", monospace`;
    ctx.textAlign = "center";
    ctx.fillText("SCRATCH TO REVEAL", width / 2, height / 2 + 8);
    ctx.font = `${Math.min(12, width / 36)}px "Space Mono", monospace`;
    ctx.fillText(">>>>>>>", width / 2, height / 2 + 30);

    ctx.strokeStyle = "rgba(255,255,255,0.15)";
    ctx.lineWidth = 1;
    ctx.setLineDash([8, 8]);
    ctx.strokeRect(12, 12, width - 24, height - 24);
    ctx.setLineDash([]);
  }, [width, height, pal]);

  const scratch = useCallback(
    (x, y) => {
      const canvas = canvasRef.current;
      if (!canvas || doneRef.current) return;
      const ctx = canvas.getContext("2d");
      ctx.globalCompositeOperation = "destination-out";
      const r = 32;
      const radGrad = ctx.createRadialGradient(x, y, 0, x, y, r);
      radGrad.addColorStop(0, "rgba(0,0,0,1)");
      radGrad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = radGrad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = "source-over";

      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let cleared = 0;
      for (let i = 3; i < imageData.data.length; i += 4) {
        if (imageData.data[i] === 0) cleared++;
      }
      const pct = cleared / (imageData.data.length / 4);
      if (pct > 0.35 && !doneRef.current) {
        doneRef.current = true;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        onComplete();
      }
    },
    [onComplete]
  );

  const getPos = (e) => {
    const rect = canvasRef.current.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: ((clientX - rect.left) / rect.width) * width,
      y: ((clientY - rect.top) / rect.height) * height,
    };
  };

  return (
    <div style={{ position: "relative", width: "100%", height, borderRadius: 16, overflow: "hidden" }}>
      <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
        {children}
      </div>
      <canvas
        ref={canvasRef}
        style={{ position: "absolute", inset: 0, width: "100%", height: "100%", cursor: "crosshair", borderRadius: 16, touchAction: "none" }}
        onMouseDown={(e) => { isDrawing.current = true; scratch(getPos(e).x, getPos(e).y); }}
        onMouseMove={(e) => { if (isDrawing.current) scratch(getPos(e).x, getPos(e).y); }}
        onMouseUp={() => (isDrawing.current = false)}
        onMouseLeave={() => (isDrawing.current = false)}
        onTouchStart={(e) => { e.preventDefault(); isDrawing.current = true; scratch(getPos(e).x, getPos(e).y); }}
        onTouchMove={(e) => { e.preventDefault(); if (isDrawing.current) scratch(getPos(e).x, getPos(e).y); }}
        onTouchEnd={() => (isDrawing.current = false)}
      />
    </div>
  );
}

/* ─── SPIN WHEEL ─────────────────────────────────────────────── */
function SpinWheel({ names, onComplete }) {
  const canvasRef = useRef(null);
  const [orderedNames, setOrderedNames] = useState([]);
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
      const timer = setTimeout(() => spinOnce(), orderedNames.length === 0 ? 500 : 1200);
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
  const [people, setPeople] = useState(INITIAL_PEOPLE);
  const [addName, setAddName] = useState("");
  const [penalties, setPenalties] = useState(DEFAULT_PENALTIES);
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
  const [revealingIdx, setRevealingIdx] = useState(-1);
  const [allRevealed, setAllRevealed] = useState(false);
  // 1 button, 2 countdown, 3 shown — for 3rd place; 3-5 for 2nd; 5-7 for 1st;
  // then 7 teaser, 8 countdown, 9 shown for the everyone-else surprise.
  const [prizePhase, setPrizePhase] = useState(0);
  const [confetti, setConfetti] = useState(false);
  const [unicorns, setUnicorns] = useState(false);
  const [sadRain, setSadRain] = useState(false);
  const [autoRevealing, setAutoRevealing] = useState(false);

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
        const { data: myVotes } = await supabase
          .from("votes")
          .select("id")
          .eq("session_id", sid)
          .eq("voter_name", voterName)
          .eq("participant_name", currentCand)
          .limit(1);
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

  // Keep the prize being revealed in the middle of the screen.
  useEffect(() => {
    if (phase !== "prizes") return;
    const idx = prizePhase >= 7 ? 3 : Math.max(0, Math.floor((prizePhase - 1) / 2));
    const el = document.getElementById(`prize-card-${idx}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [phase, prizePhase]);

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
    setPrizePhase(1);
    setPhase("prizes");
  }

  // After a host refresh mid-intro: names are already locked, so pick up from here.
  function resumeIntro(toWheel) {
    if (toWheel) {
      setPhase("spin");
      return;
    }
    setPrizePhase(1);
    setPhase("prizes");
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
    let allVoteRows;
    try {
      // Page past the 1000-row cap so large sessions tally every vote.
      allVoteRows = await fetchAllRows("votes", (q) => q.eq("session_id", sid));
    } catch (e) {
      console.error("Failed to load votes for results", e);
      alert("Couldn't load all votes — check your connection and try again.");
      return false;
    }
    if (!allVoteRows) return false;

    // Rank the people who presented. Someone on the list who never joined has
    // no scores, and must not end up "last" and stuck with the penalty.
    const scored = computeResults(allVoteRows, order, CATEGORIES);
    setResults(scored);
    setRevealed(Array(scored.length).fill(false));
    setRevealingIdx(-1);
    setAllRevealed(false);
    setPhase("results");
    await supabase.from("sessions").update({ phase: "results" }).eq("id", sid);
    return true;
  }

  function revealSlot(idx) {
    setRevealed((prev) => {
      const next = [...prev];
      next[idx] = true;
      return next;
    });
    if (idx === results.length - 1 && results.length > 1) {
      setSadRain(true);
      setTimeout(() => setSadRain(false), 4000);
    }
    if (idx === 0) celebrate(7000, true);
    else if (PRIZES[idx + 1]) celebrate(3500);
    const allNowRevealed = revealed.every((r, i) => (i === idx ? true : r));
    if (allNowRevealed) {
      setAllRevealed(true);
      celebrate(7000, true);
    }
  }

  function triggerAutoReveal() {
    setAutoRevealing(true);
    const total = results.length;
    const revealOne = (idx) => {
      setTimeout(
        () => {
          revealSlot(idx);
          setRevealingIdx(idx);
          if (idx > 0) {
            revealOne(idx - 1);
          } else {
            setAllRevealed(true);
            setAutoRevealing(false);
            celebrate(7000, true);
          }
        },
        idx === total - 1 ? 500 : 2000
      );
    };
    revealOne(total - 1);
  }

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
    }
    sessionIdRef.current = null;
    roundRef.current = 0;
    liveRef.current = freshLive(0);
    setLive(liveRef.current);
    setWantHand(null);
    setPrizePhase(0);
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
    setAutoRevealing(false);
    setRevealingIdx(-1);
  }

  const ceoResetBtn = isCeo && phase !== "setup" ? (
    <button
      onClick={resetShow}
      style={{
        position: "fixed", top: 12, right: 12, zIndex: 10000,
        background: "rgba(255,50,50,0.15)", border: "1px solid rgba(255,50,50,0.3)",
        borderRadius: 10, padding: "6px 14px", cursor: "pointer",
        color: "rgba(255,100,100,0.7)", fontSize: 11, fontWeight: 700,
        fontFamily: "'Trebuchet MS', sans-serif", letterSpacing: 0.5,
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
      padding: "52px 24px 40px",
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
            Initializing…
          </h1>
          <span style={{ fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: 2, color: "rgba(0,17,255,0.7)" }}>
            STATUS: CONNECTING TO FIELD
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
        <div style={S.page}>
          <div style={{ textAlign: "center", marginBottom: 40 }}>
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 18 }}>
              <TenkaraLogo size={30} />
            </div>
            <div style={{ marginBottom: 18 }}>
              <TechTag>Talent Show Part 2 · Field Tested</TechTag>
            </div>
            <h1 style={{ ...S.title, fontSize: 92, margin: "0 0 4px", lineHeight: 0.88 }}>
              Tenkara
            </h1>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "center",
                margin: "4px 0 18px",
                fontFamily: "var(--font-mono)",
                fontWeight: 700,
                fontSize: 26,
                letterSpacing: 10,
                textTransform: "uppercase",
              }}
            >
              <div
                style={{
                  background: "#0011FF",
                  color: "#FFFAD0",
                  padding: "8px 20px 8px 30px",
                  boxShadow: "0 8px 32px rgba(0,17,255,0.4)",
                }}
              >
                Programathon
              </div>
              <div
                style={{
                  background: "#FFFAD0",
                  color: "#050505",
                  padding: "8px 18px",
                  letterSpacing: 0,
                }}
              >
                😈
              </div>
            </div>
            <div
              style={{
                fontFamily: "var(--font-mono)",
                fontWeight: 700,
                color: "rgba(0,17,255,0.6)",
                letterSpacing: 4,
                fontSize: 16,
                margin: "0 0 10px",
              }}
            >
              &gt;&gt;&gt;&gt;&gt;&gt;&gt;
            </div>
            <p
              style={{
                color: "rgba(255,250,208,0.6)",
                fontSize: 13,
                margin: 0,
                fontFamily: "var(--font-mono)",
                letterSpacing: 2,
              }}
            >
              FIELD-TESTED JUDGING — FIVE CATEGORIES — 50 POINTS
            </p>
          </div>

          <div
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
                Everyone on this list votes AND has their program judged. Voting
                order is randomized. Ben Stern (CEO) votes last.
              </p>

              <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
                <input
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && addName.trim()) {
                      setPeople((p) => [...p, addName.trim()]);
                      setAddName("");
                    }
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
                  onClick={() => {
                    if (addName.trim()) {
                      setPeople((p) => [...p, addName.trim()]);
                      setAddName("");
                    }
                  }}
                  style={{ ...S.btn(), padding: "10px 18px", fontSize: 18 }}
                >
                  +
                </button>
              </div>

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
                Double-click a name to add/edit penalty.
              </div>
            </div>

            {/* Right: Rubric */}
            <div style={S.card()}>
              <span style={S.label}>Scoring Rubric — 50 Points Total</span>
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
                <strong style={{ color: "#FFFAD0" }}>Ben (CEO):</strong> 1–5
                per category = up to{" "}
                <strong style={{ color: "#FFFAD0" }}>25 pts</strong>
                <br />
                <strong style={{ color: "#2D4BFF" }}>Team:</strong> Everyone
                votes 1–5, scores averaged = up to{" "}
                <strong style={{ color: "#2D4BFF" }}>25 pts</strong>
                <br />
                <strong style={{ color: "#fff" }}>
                  Max total: 50 pts per participant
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
              Start the Show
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
          <LockScreen voterName={pendingVoter} onUnlock={unlockAndVote} />
        )}
        <div style={S.page}>
          <div style={{ textAlign: "center", marginBottom: 32 }}>
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
              <TenkaraLogo size={24} />
            </div>
            <div style={{ marginBottom: 12 }}><TechTag>Tenkara Programathon 😈</TechTag></div>
            <h1 style={{ ...S.title, fontSize: 48, margin: "0 0 8px" }}>
              Claim Your Name
            </h1>
            <p style={{ color: "rgba(255,250,208,0.5)", fontSize: 13, margin: 0, fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
              {sessionLocked
                ? "NAMES LOCKED — AWAITING PRESENTATION ORDER…"
                : "TAP YOUR NAME TO JOIN THE SESSION"}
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

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 14, maxWidth: 860, margin: "0 auto" }}>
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
     PHASE: PRIZES — Host reveals what's on the line, third place up to first,
     then the surprise for everyone else
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "prizes") {
    const steps = [
      { rank: 3, cta: "Reveal third place prize", label: "Third place takes home…" },
      { rank: 2, cta: "Reveal second place prize", label: "Second place takes home…" },
      { rank: 1, cta: "Reveal the grand prize", label: "And first place wins…" },
    ];
    const card = (lit, color) => ({
      borderRadius: 6,
      padding: 28,
      textAlign: "center",
      border: `1px solid ${lit ? color : "rgba(0,17,255,0.45)"}`,
      background: lit ? "rgba(255,250,208,0.05)" : "rgba(255,250,208,0.03)",
      boxShadow: lit ? `0 0 40px ${color}40` : "none",
      animation: "bounceIn 0.6s ease",
      transition: "border-color 0.4s, box-shadow 0.4s",
    });
    const tag = { fontFamily: "var(--font-mono)", fontSize: 12, fontWeight: 700, letterSpacing: 4, textTransform: "uppercase", marginBottom: 16 };
    const cta = { ...S.btn(), fontSize: 18, padding: "18px 44px", animation: "pulse 2s ease-in-out infinite", boxShadow: "0 8px 40px rgba(0,17,255,0.45)" };

    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <Confetti active={confetti} />
        <UnicornCelebration active={unicorns} />
        <div style={S.page}>
          <div style={{ textAlign: "center", marginBottom: 36 }}>
            <div style={{ marginBottom: 14 }}><TechTag>Tenkara Programathon 😈</TechTag></div>
            <h1 style={{ ...S.title, fontSize: 52, margin: 0 }}>What You're Playing For</h1>
            <p style={{ color: "rgba(255,250,208,0.45)", fontSize: 13, margin: "10px 0 0", fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
              THREE CASH PRIZES. THIRD PLACE FIRST.
            </p>
          </div>

          <div style={{ maxWidth: 740, margin: "0 auto", display: "flex", flexDirection: "column", gap: 24 }}>
            {steps.map((step, i) => {
              const start = 1 + i * 2; // button, then countdown, then shown
              if (prizePhase < start) return null;
              const prize = PRIZES[step.rank];
              const shown = prizePhase >= start + 2;
              return (
                <div key={step.rank} id={`prize-card-${i}`} style={card(shown, prize.color)}>
                  <div style={{ ...tag, color: shown ? prize.color : "rgba(255,250,208,0.5)" }}>{prize.place}</div>
                  {prizePhase === start && (
                    <button onClick={() => setPrizePhase(start + 1)} style={cta}>{step.cta}</button>
                  )}
                  {prizePhase === start + 1 && (
                    <CountdownReveal
                      key={step.rank}
                      label={step.label}
                      onComplete={() => {
                        setPrizePhase(start + 2);
                        celebrate(step.rank === 1 ? 9000 : 4500, step.rank === 1);
                      }}
                    />
                  )}
                  {shown && (
                    <div style={{ animation: "bounceIn 0.8s ease" }}>
                      <div style={{ fontFamily: "var(--font-display)", fontWeight: 500, fontSize: step.rank === 1 ? 120 : 84, lineHeight: 1, letterSpacing: "-2px", color: "#FFFAD0" }}>
                        {prize.amount}
                      </div>
                      <div style={{ marginTop: 12, fontFamily: "var(--font-mono)", fontSize: 12, letterSpacing: 3, color: "rgba(255,250,208,0.5)", textTransform: "uppercase" }}>
                        Cash
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {/* The surprise: everyone else wins too */}
            {prizePhase >= 7 && (
              <div id="prize-card-3" style={card(prizePhase >= 9, "#02FF06")}>
                <div style={{ ...tag, color: "#02FF06" }}>One more thing</div>
                {prizePhase === 7 && (
                  <>
                    <div style={{ ...S.title, fontSize: 40, marginBottom: 10 }}>Surprise. Everyone is a winner.</div>
                    <p style={{ color: "rgba(255,250,208,0.55)", fontSize: 15, margin: "0 0 22px" }}>
                      Fourth place through last place: nobody goes home empty-handed.
                    </p>
                    <button onClick={() => setPrizePhase(8)} style={cta}>Reveal what everyone else wins</button>
                  </>
                )}
                {prizePhase === 8 && (
                  <CountdownReveal
                    key="shirt"
                    label="Everyone else wins…"
                    onComplete={() => {
                      setPrizePhase(9);
                      celebrate(6000);
                    }}
                  />
                )}
                {prizePhase >= 9 && (
                  <div>
                    <ShirtReveal />
                    <div style={{ ...S.title, fontSize: 40, marginTop: 18 }}>{SHIRT_PRIZE}</div>
                    <p style={{ color: "rgba(255,250,208,0.55)", fontSize: 15, margin: "10px 0 0" }}>
                      For everyone outside the top three. You showed up. Here is a shirt that says so.
                    </p>
                  </div>
                )}
              </div>
            )}

            {prizePhase >= 9 && (
              <div style={{ textAlign: "center", marginTop: 8 }}>
                <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, letterSpacing: 1.5, color: "rgba(255,250,208,0.5)", textTransform: "uppercase", marginBottom: 18 }}>
                  1st {PRIZES[1].amount} · 2nd {PRIZES[2].amount} · 3rd {PRIZES[3].amount} · Everyone else: the shirt
                </div>
                <button onClick={startSpinFromPrizes} style={{ ...cta, fontSize: 20, padding: "20px 56px" }}>
                  Let's Spin the Wheel
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  /* ═══════════════════════════════════════════════════════════════
     PHASE: SPIN — Wheel determines presentation order (CEO only)
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "spin")
    return (
      <div style={S.root}>
        <StarBg />
        {ceoResetBtn}
        <div style={{ ...S.page, textAlign: "center" }}>
          <div style={{ marginBottom: 32 }}>
            <div style={{ marginBottom: 14 }}><TechTag color="#FF4800">Randomizing Sequence</TechTag></div>
            <h1 style={{ ...S.title, fontSize: 52, margin: 0 }}>
              Spinning for Order
            </h1>
            <p style={{ color: "rgba(255,250,208,0.45)", fontSize: 13, margin: "10px 0 0", fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
              THE WHEEL DECIDES THE PRESENTATION ORDER…
            </p>
          </div>
          <SpinWheel names={[...claimedVoters].filter((n) => n !== CEO_NAME)} onComplete={onWheelComplete} />
        </div>
      </div>
    );

  /* ═══════════════════════════════════════════════════════════════
     PHASE: VOTING — One candidate at a time, everyone votes together
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "voting" && currentCandidate && activeVoter) {
    const candidateColor = AVATAR_COLORS[people.indexOf(currentCandidate) % AVATAR_COLORS.length];
    const voterColor = AVATAR_COLORS[people.indexOf(activeVoter) % AVATAR_COLORS.length] || "#888";
    const isSelf = activeVoter === currentCandidate && activeVoter !== CEO_NAME;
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
          <div style={{ ...S.page, maxWidth: 680, margin: "0 auto" }}>
            <div style={{ textAlign: "center", marginBottom: 24 }}>
              <div style={{ marginBottom: 14 }}>
                <TechTag color={isSelf ? "#FFFAD0" : "#02FF06"}>{isSelf ? "Now Presenting — You" : "Vote Recorded"}</TechTag>
              </div>
              <h2 style={{ ...S.title, fontSize: 38, margin: "4px 0 0" }}>
                {isSelf ? `It's your turn, ${activeVoter}` : "Vote Submitted"}
              </h2>
              <p style={{ color: "rgba(255,250,208,0.5)", fontSize: 13, margin: "8px 0 0", fontFamily: "var(--font-mono)", letterSpacing: 1 }}>
                {isSelf
                  ? "SIT BACK WHILE EVERYONE ELSE RATES YOU"
                  : "WAITING FOR EVERYONE ELSE…"}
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
                      style={{ ...S.btn(), fontSize: 16, padding: "14px 40px", animation: "pulse 2s ease-in-out infinite" }}
                    >
                      {isLastRound ? "See Results" : `Next: ${presentationOrder[currentRound + 1]}`}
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
                      Force {isLastRound ? "Results" : "Next"} ({pendingList.length} missing)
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
        <div style={S.page}>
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

          <div style={{ display: "grid", gridTemplateColumns: "1fr 360px", gap: 24, alignItems: "start" }}>
            {/* LEFT: Scoring card */}
            <div style={S.card()}>
              <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 28, paddingBottom: 20, borderBottom: "1px solid rgba(255,255,255,0.1)" }}>
                <div style={{ width: 64, height: 64, borderRadius: "50%", background: candidateColor, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, fontWeight: 900, color: "#000", boxShadow: `0 6px 24px ${candidateColor}55`, flexShrink: 0 }}>
                  {initials(currentCandidate)}
                </div>
                <div>
                  <div style={{ color: "rgba(0,17,255,0.85)", fontSize: 11, fontWeight: 700, letterSpacing: 2, textTransform: "uppercase", fontFamily: "var(--font-mono)" }}>Now Rating</div>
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
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
                      <div>
                        <span style={{ fontSize: 12, marginRight: 8, fontFamily: "var(--font-mono)", color: "#0011FF", fontWeight: 700 }}>{cat.icon}</span>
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
                        <button key={n} onClick={() => setScore(cat.id, n)} style={{
                          flex: 1, height: 48, borderRadius: 12, border: "none", cursor: "pointer", fontWeight: 900, fontSize: 16, fontFamily: "inherit",
                          background: val >= n ? `linear-gradient(135deg, ${AVATAR_COLORS[((val - 1) * 4) % AVATAR_COLORS.length]}, ${AVATAR_COLORS[(val * 3) % AVATAR_COLORS.length]})` : "rgba(255,255,255,0.07)",
                          color: val >= n ? "#000" : "rgba(255,255,255,0.3)", transition: "all 0.15s",
                          transform: val === n ? "scale(1.08)" : "scale(1)", boxShadow: val === n ? "0 4px 16px rgba(0,0,0,0.3)" : "none",
                        }}>{n}</button>
                      ))}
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
            <div style={{ position: "sticky", top: 24 }}>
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
     PHASE: RESULTS — Scratch-off Lottery Reveal!
  ═══════════════════════════════════════════════════════════════ */
  if (phase === "results") {
    const RANK_STYLES = [
      {
        bg: "linear-gradient(135deg, #FFFAD022, #FFFAD008)",
        border: "#FFFAD0",
        glow: "#FFFAD066",
        label: "01 — CHAMPION",
        labelColor: "#FFFAD0",
      },
      {
        bg: "linear-gradient(135deg, #0011FF22, #0011FF08)",
        border: "#0011FF",
        glow: "#0011FF66",
        label: "02 — RUNNER-UP",
        labelColor: "#8FA0FF",
      },
      {
        bg: "linear-gradient(135deg, #8FA0FF22, #8FA0FF08)",
        border: "#8FA0FF",
        glow: "#8FA0FF44",
        label: "03 — THIRD PLACE",
        labelColor: "#8FA0FF",
      },
    ];
    const LAST_STYLE = {
      bg: "rgba(255,2,2,0.06)",
      border: "rgba(255,2,2,0.25)",
      label: "LAST PLACE",
      labelColor: "#FF0202",
    };

    const revealedCount = revealed.filter(Boolean).length;

    return (
      <div style={S.root}>

        <StarBg />
        {ceoResetBtn}
        <Confetti active={confetti} />
        <UnicornCelebration active={unicorns} />
        <SadRain active={sadRain} />
        <div style={S.page}>
          <div style={{ textAlign: "center", marginBottom: 32 }}>
            <div style={{ display: "flex", justifyContent: "center", marginBottom: 14 }}>
              <TenkaraLogo size={24} />
            </div>
            <div style={{ marginBottom: 12 }}><TechTag color="#02FF06">Results Compiled · Field Tested</TechTag></div>
            <h1 style={{ ...S.title, fontSize: 60, margin: 0 }}>
              The Results Are In
            </h1>
            <p
              style={{
                color: "rgba(255,250,208,0.45)",
                margin: "10px 0 0",
                fontSize: 13,
                fontFamily: "var(--font-mono)",
                letterSpacing: 1,
              }}
            >
              {revealedCount === 0
                ? "SCRATCH EACH CARD TO REVEAL — OR AUTO-REVEAL LAST TO FIRST"
                : allRevealed
                  ? "ALL RESULTS COMPILED — FIELD TESTED"
                  : `${revealedCount} OF ${results.length} REVEALED…`}
            </p>
          </div>

          {!allRevealed && (
            <div
              style={{
                textAlign: "center",
                marginBottom: 32,
                display: "flex",
                gap: 16,
                justifyContent: "center",
                flexWrap: "wrap",
              }}
            >
              <button
                onClick={triggerAutoReveal}
                disabled={autoRevealing}
                style={{
                  ...S.btn("#0011FF", "#FFFAD0"),
                  fontSize: 18,
                  padding: "18px 48px",
                  boxShadow:
                    "0 8px 40px rgba(0,17,255,0.5), 0 0 0 3px rgba(255,250,208,0.2)",
                  animation: autoRevealing
                    ? "none"
                    : "pulse 2s ease-in-out infinite",
                  opacity: autoRevealing ? 0.6 : 1,
                }}
              >
                {autoRevealing
                  ? "Revealing…"
                  : "Auto Reveal (Last → First)"}
              </button>
            </div>
          )}

          <div
            style={{
              maxWidth: 800,
              margin: "0 auto",
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            {results.map((r, i) => {
              const isRev = revealed[i];
              const rank = i + 1;
              const isLast = i === results.length - 1 && results.length > 1;
              const rs =
                rank <= 3
                  ? RANK_STYLES[i]
                  : isLast
                    ? LAST_STYLE
                    : null;
              const personColor =
                AVATAR_COLORS[people.indexOf(r.name) % AVATAR_COLORS.length];

              return (
                <div
                  key={r.name}
                  style={{
                    position: "relative",
                    borderRadius: 20,
                    overflow: "hidden",
                    border: `1px solid ${isRev && rs ? rs.border : "rgba(255,255,255,0.08)"}`,
                    background:
                      isRev && rs ? rs.bg : "rgba(255,255,255,0.04)",
                    boxShadow:
                      isRev && rs && rank <= 3
                        ? `0 0 32px ${rs.glow}`
                        : "none",
                    transition: "all 0.6s ease",
                    transform:
                      isRev && rank === 1 ? "scale(1.02)" : "scale(1)",
                    animation: isRev
                      ? "slideInUp 0.6s ease backwards"
                      : "none",
                    animationDelay: isRev ? "0.1s" : "0s",
                  }}
                >
                  {/* Scratch overlay — interactive lottery ticket */}
                  {!isRev && !autoRevealing && (
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        zIndex: 10,
                        borderRadius: 20,
                      }}
                    >
                      <ScratchCard
                        width={800}
                        height={100}
                        onComplete={() => revealSlot(i)}
                      >
                        <div
                          style={{
                            color: "rgba(255,255,255,0.15)",
                            fontSize: 13,
                            fontWeight: 700,
                          }}
                        >
                          #{rank}
                        </div>
                      </ScratchCard>
                    </div>
                  )}

                  {/* Auto-reveal overlay */}
                  {!isRev && autoRevealing && (
                    <div
                      style={{
                        position: "absolute",
                        inset: 0,
                        zIndex: 10,
                        background:
                          "linear-gradient(135deg, #060a2e 0%, #0011FF 50%, #060a2e 100%)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 8,
                        borderRadius: 6,
                        animation:
                          revealingIdx === i
                            ? "scratchOff 0.8s ease forwards"
                            : "none",
                      }}
                    >
                      {Array.from({ length: 9 }).map((_, j) => (
                        <span
                          key={j}
                          style={{
                            fontFamily: "var(--font-mono)",
                            fontSize: 20,
                            fontWeight: 700,
                            color: j % 2 ? "#FFFAD0" : "rgba(255,250,208,0.4)",
                          }}
                        >
                          &gt;
                        </span>
                      ))}
                      <div
                        style={{
                          position: "absolute",
                          color: "rgba(255,250,208,0.4)",
                          fontSize: 10,
                          letterSpacing: 2,
                          fontFamily: "var(--font-mono)",
                          textTransform: "uppercase",
                          bottom: 12,
                        }}
                      >
                        Locked
                      </div>
                    </div>
                  )}

                  {/* Content */}
                  <div style={{ padding: 20 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 16,
                        marginBottom: isRev ? 16 : 0,
                      }}
                    >
                      <div
                        style={{
                          width: 56,
                          height: 56,
                          borderRadius: "50%",
                          flexShrink: 0,
                          background: rs
                            ? `linear-gradient(135deg, ${rs.border}44, ${rs.border}22)`
                            : "rgba(255,255,255,0.06)",
                          border: `2px solid ${rs ? rs.border : "rgba(255,255,255,0.1)"}`,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          fontSize:
                            rank <= 3 ? 20 : isLast ? 18 : 16,
                          fontWeight: 700,
                          fontFamily: "var(--font-mono)",
                          color: rs ? rs.labelColor : "#888",
                        }}
                      >
                        {rank <= 3
                          ? String(rank).padStart(2, "0")
                          : isLast
                            ? "XX"
                            : `#${rank}`}
                      </div>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 12,
                          flex: 1,
                        }}
                      >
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
                        <div>
                          <div
                            style={{
                              color: rs ? rs.labelColor : "#fff",
                              fontWeight: 900,
                              fontSize: 20,
                            }}
                          >
                            {r.name}
                          </div>
                          {rs && (
                            <div
                              style={{
                                fontSize: 11,
                                fontWeight: 700,
                                letterSpacing: 1.5,
                                color: rs.labelColor,
                                opacity: 0.8,
                              }}
                            >
                              {rs.label}
                            </div>
                          )}
                        </div>
                      </div>

                      <div style={{ textAlign: "right" }}>
                        <div
                          style={{
                            fontSize: 38,
                            fontWeight: 900,
                            color: rs ? rs.labelColor : "#fff",
                            lineHeight: 1,
                          }}
                        >
                          {r.total}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: "rgba(255,255,255,0.3)",
                          }}
                        >
                          / 50 pts
                        </div>
                      </div>
                    </div>

                    {isRev && (
                      <>
                        {/* Category breakdown — blended scores */}
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 8, marginBottom: 14 }}>
                          {r.catBreakdown.map((cb) => (
                            <div key={cb.id} style={{ background: "rgba(255,255,255,0.04)", borderRadius: 10, padding: "8px 6px", textAlign: "center" }}>
                              <div style={{ fontSize: 16, marginBottom: 2 }}>{cb.icon}</div>
                              <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginBottom: 4, lineHeight: 1.2 }}>{cb.name}</div>
                              <div style={{ fontSize: 18, fontWeight: 900, color: "#fff" }}>
                                {Math.round((cb.ceo + cb.team) * 10) / 10}
                              </div>
                              <div style={{ fontSize: 9, color: "rgba(255,255,255,0.2)" }}>/10</div>
                            </div>
                          ))}
                        </div>

                        {/* Hover audit trail (CEO only) */}
                        {isCeo && r.voterAudit && (
                          <details style={{ marginTop: 8, cursor: "pointer" }}>
                            <summary style={{ fontSize: 11, color: "rgba(255,255,255,0.3)", fontWeight: 600, letterSpacing: 1, textTransform: "uppercase", listStyle: "none", textAlign: "center", padding: "6px 0" }}>
                              View individual votes ({r.voterAudit.length + 1} voters)
                            </summary>
                            <div style={{ marginTop: 8, background: "rgba(0,0,0,0.2)", borderRadius: 12, padding: 12, maxHeight: 200, overflowY: "auto" }}>
                              {/* CEO row */}
                              <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                                <div style={{ width: 80, fontSize: 11, fontWeight: 700, color: "#FFE66D" }}>CEO (Ben)</div>
                                {CATEGORIES.map((cat) => (
                                  <div key={cat.id} style={{ flex: 1, textAlign: "center", fontSize: 12, color: "#FFE66D", fontWeight: 700 }}>{r.ceoBreakdown?.[cat.id] || "—"}</div>
                                ))}
                                <div style={{ width: 50, textAlign: "right", fontSize: 12, fontWeight: 800, color: "#FFE66D" }}>{r.ceoTotal}</div>
                              </div>
                              {/* Team rows */}
                              {r.voterAudit.map((v) => (
                                <div key={v.name} style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0", borderBottom: "1px solid rgba(255,255,255,0.04)" }}>
                                  <div style={{ width: 80, fontSize: 11, color: "rgba(255,255,255,0.5)", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.name}</div>
                                  {CATEGORIES.map((cat) => (
                                    <div key={cat.id} style={{ flex: 1, textAlign: "center", fontSize: 12, color: "rgba(255,255,255,0.4)" }}>{v.scores[cat.id] || "—"}</div>
                                  ))}
                                  <div style={{ width: 50, textAlign: "right", fontSize: 12, fontWeight: 700, color: "rgba(255,255,255,0.5)" }}>{v.total}</div>
                                </div>
                              ))}
                              {/* Header row */}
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
                          <div style={{ marginTop: 14, textAlign: "center" }}>
                            <div style={{
                              padding: "16px 20px", background: "rgba(255,2,2,0.07)",
                              borderRadius: 6, border: "1px solid rgba(255,2,2,0.2)", marginBottom: 8,
                            }}>
                              <div style={{ fontSize: 11, marginBottom: 8, animation: "sadDrip 2s ease-in-out infinite", fontFamily: "var(--font-mono)", letterSpacing: 3, color: "#FF0202", textTransform: "uppercase" }}>
                                Critical — Last Place
                              </div>
                              <div style={{ fontSize: 15, color: "#FFFAD0", fontStyle: "italic", fontFamily: "var(--font-display)", marginBottom: penalties[r.name] ? 12 : 0 }}>
                                {SAD_QUOTES[r.name.length % SAD_QUOTES.length]}
                              </div>
                              {penalties[r.name] && (
                                <div style={{
                                  marginTop: 8, padding: "14px 18px",
                                  background: "linear-gradient(135deg, rgba(255,50,50,0.15), rgba(255,50,50,0.05))",
                                  border: "2px solid rgba(255,50,50,0.4)", borderRadius: 14,
                                  animation: "bounceIn 0.8s ease",
                                }}>
                                  <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 3, color: "rgba(255,50,50,0.5)", textTransform: "uppercase", marginBottom: 6 }}>
                                    THE PENALTY
                                  </div>
                                  <div style={{
                                    fontSize: 18, fontWeight: 900, color: "#FF6B6B", lineHeight: 1.4,
                                  }}>
                                    {r.name} must eat:
                                  </div>
                                  <div style={{
                                    fontSize: 16, color: "#fff", fontWeight: 700, marginTop: 6, lineHeight: 1.5,
                                    background: "linear-gradient(90deg, #FF6B6B, #ff9f43, #FF6B6B)",
                                    backgroundSize: "200%", WebkitBackgroundClip: "text", WebkitTextFillColor: "transparent",
                                    animation: "textShine 3s linear infinite",
                                  }}>
                                    {penalties[r.name]}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>
                        )}
                        <div
                          style={{
                            marginTop: 14,
                            textAlign: "center",
                            padding: PRIZES[rank] ? "14px 16px" : "10px 16px",
                            borderRadius: 6,
                            border: `1px solid ${PRIZES[rank] ? "rgba(255,250,208,0.4)" : "rgba(255,250,208,0.12)"}`,
                            background: PRIZES[rank] ? "rgba(255,250,208,0.07)" : "transparent",
                          }}
                        >
                          <div style={{ fontFamily: "var(--font-mono)", fontSize: 10, fontWeight: 700, letterSpacing: 2, color: "rgba(255,250,208,0.5)", textTransform: "uppercase", marginBottom: 4 }}>
                            {PRIZES[rank] ? `${PRIZES[rank].place} wins` : "Takes home"}
                          </div>
                          <div style={{ fontFamily: "var(--font-display)", fontWeight: 500, color: "#FFFAD0", lineHeight: 1.1, fontSize: rank === 1 ? 44 : PRIZES[rank] ? 32 : 16 }}>
                            {prizeForRank(rank)}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {allRevealed && isCeo && (
            <div style={{ textAlign: "center", marginTop: 40 }}>
              <button
                onClick={resetShow}
                style={{ ...S.btn(), fontSize: 14, padding: "14px 36px" }}
              >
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
          <div><TechTag color="#02FF06">Session Complete · Field Tested</TechTag></div>
          <h1 style={{ ...S.title, fontSize: 44, margin: 0 }}>
            Voting Has Concluded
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
            All votes are locked in. Thanks for participating.
            <br />
            Ben is about to reveal the results live…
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
