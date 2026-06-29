import { useState, useEffect, useRef } from "react";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { ActionPlan } from "./ActionPlan";
import emailjs from "emailjs-com";
import { auth, db } from "./firebase";
import {
  collection, addDoc, onSnapshot,
  doc, getDoc, updateDoc, increment
} from "firebase/firestore";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
} from "firebase/auth";

const genAI = new GoogleGenerativeAI(import.meta.env.VITE_GEMINI_API_KEY);

const ESCALATION_LEVELS = [
  { level: 0, label: "Ward Office", days: 3 },
  { level: 1, label: "Municipal Corporation", days: 5 },
  { level: 2, label: "District Administration", days: 7 },
  { level: 3, label: "State Government", days: null },
];

const DUPLICATE_RADIUS_KM = 3;
const CITY_RADIUS_KM = 15;

async function getAddress(lat, lng) {
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lng}&format=json`
    );
    const data = await res.json();
    return data.display_name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  } catch {
    return `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  }
}

function safeParseJSON(text) {
  try {
    const clean = text.replace(/```json|```/g, "").trim();
    return JSON.parse(clean);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (match) return JSON.parse(match[0]);
    throw new Error("JSON parse failed");
  }
}

function getDistance(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2) * Math.sin(dLat/2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng/2) * Math.sin(dLng/2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function daysSince(timestampMs) {
  return (Date.now() - timestampMs) / (1000 * 60 * 60 * 24);
}

// ─── Design tokens ────────────────────────────────────────────────────────────
const T = {
  bg: "#08090d",
  surface: "#0f1117",
  card: "#13161f",
  border: "#1e2330",
  borderGlow: "#f59e0b33",
  accent: "#f59e0b",
  accentDim: "#f59e0b22",
  accentHover: "#fbbf24",
  blue: "#3b82f6",
  green: "#10b981",
  red: "#ef4444",
  orange: "#f97316",
  textPrimary: "#f1f5f9",
  textSecondary: "#94a3b8",
  textMuted: "#475569",
  severityHigh: "#ef4444",
  severityMed: "#f97316",
  severityLow: "#10b981",
};

const globalCSS = `
  @import url('https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@300;400;500;600;700&family=Inter:wght@300;400;500;600&display=swap');

  * { box-sizing: border-box; margin: 0; padding: 0; }

  body {
    background: ${T.bg};
    color: ${T.textPrimary};
    font-family: 'Inter', sans-serif;
    min-height: 100vh;
  }

  .nv-display { font-family: 'Space Grotesk', sans-serif; }

  .pulse-ring {
    position: absolute;
    border-radius: 50%;
    animation: pulseRing 2.4s ease-out infinite;
    border: 2px solid ${T.accent};
    opacity: 0;
  }
  @keyframes pulseRing {
    0%   { transform: scale(0.6); opacity: 0.8; }
    100% { transform: scale(2.4); opacity: 0; }
  }

  .spin { animation: spin 1s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }

  .fade-in {
    animation: fadeIn 0.35s ease forwards;
  }
  @keyframes fadeIn {
    from { opacity: 0; transform: translateY(8px); }
    to   { opacity: 1; transform: translateY(0); }
  }

  .card-hover {
    transition: border-color 0.2s, box-shadow 0.2s;
  }
  .card-hover:hover {
    border-color: ${T.accent}55 !important;
    box-shadow: 0 0 28px ${T.accent}18 !important;
  }

  .btn-accent {
    background: linear-gradient(135deg, ${T.accent}, #d97706);
    color: #0a0700;
    border: none;
    border-radius: 10px;
    font-family: 'Space Grotesk', sans-serif;
    font-weight: 600;
    cursor: pointer;
    transition: opacity 0.15s, transform 0.1s;
  }
  .btn-accent:hover { opacity: 0.9; transform: translateY(-1px); }
  .btn-accent:active { transform: translateY(0); }
  .btn-accent:disabled { opacity: 0.45; cursor: not-allowed; transform: none; }

  .btn-ghost {
    background: ${T.surface};
    color: ${T.textPrimary};
    border: 1px solid ${T.border};
    border-radius: 10px;
    font-family: 'Inter', sans-serif;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s;
  }
  .btn-ghost:hover { border-color: ${T.accent}66; background: ${T.card}; }
  .btn-ghost:disabled { opacity: 0.4; cursor: not-allowed; }

  .tab-btn {
    flex: 1;
    padding: 0.65rem 0.5rem;
    border: 1px solid ${T.border};
    border-radius: 10px;
    background: ${T.surface};
    color: ${T.textSecondary};
    font-family: 'Space Grotesk', sans-serif;
    font-size: 0.82rem;
    font-weight: 500;
    cursor: pointer;
    transition: all 0.18s;
    white-space: nowrap;
  }
  .tab-btn.active {
    background: ${T.accent};
    color: #0a0700;
    border-color: ${T.accent};
    font-weight: 700;
  }
  .tab-btn:not(.active):hover {
    border-color: ${T.accent}55;
    color: ${T.textPrimary};
  }

  .input-field {
    width: 100%;
    padding: 0.7rem 1rem;
    background: ${T.surface};
    color: ${T.textPrimary};
    border: 1px solid ${T.border};
    border-radius: 10px;
    font-family: 'Inter', sans-serif;
    font-size: 0.9rem;
    outline: none;
    transition: border-color 0.15s;
  }
  .input-field:focus { border-color: ${T.accent}88; }

  .severity-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 10px;
    border-radius: 20px;
    font-size: 0.72rem;
    font-weight: 600;
    font-family: 'Space Grotesk', sans-serif;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .progress-bar {
    height: 6px;
    border-radius: 3px;
    background: ${T.surface};
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    border-radius: 3px;
    background: linear-gradient(90deg, ${T.accent}, #d97706);
    transition: width 0.4s ease;
  }

  .tag {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 4px;
    font-size: 0.72rem;
    font-weight: 500;
    font-family: 'Space Grotesk', sans-serif;
  }

  .report-count-badge {
    background: linear-gradient(135deg, #7c3aed22, #7c3aed44);
    border: 1px solid #7c3aed66;
    border-radius: 8px;
    padding: 0.4rem 0.75rem;
    font-size: 0.78rem;
    color: #c4b5fd;
    font-family: 'Space Grotesk', sans-serif;
    font-weight: 500;
  }

  .logo-pulse-wrapper {
    position: relative;
    width: 54px;
    height: 54px;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .file-upload-area {
    border: 2px dashed ${T.border};
    border-radius: 14px;
    padding: 2rem 1rem;
    text-align: center;
    cursor: pointer;
    transition: border-color 0.2s, background 0.2s;
    background: ${T.surface};
  }
  .file-upload-area:hover {
    border-color: ${T.accent}77;
    background: ${T.accentDim};
  }

  .escalation-track {
    display: flex;
    gap: 0;
    position: relative;
  }
  .escalation-node {
    display: flex;
    flex-direction: column;
    align-items: center;
    flex: 1;
    position: relative;
  }
  .escalation-dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    z-index: 1;
    position: relative;
  }
  .escalation-line {
    position: absolute;
    top: 4px;
    left: 50%;
    right: -50%;
    height: 2px;
    z-index: 0;
  }

  /* Scrollbar */
  ::-webkit-scrollbar { width: 6px; }
  ::-webkit-scrollbar-track { background: ${T.bg}; }
  ::-webkit-scrollbar-thumb { background: ${T.border}; border-radius: 3px; }
  ::-webkit-scrollbar-thumb:hover { background: ${T.textMuted}; }
`;

// ─── Components ───────────────────────────────────────────────────────────────

function Logo() {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
      <div className="logo-pulse-wrapper">
        <div className="pulse-ring" style={{ width: "36px", height: "36px", animationDelay: "0s" }} />
        <div className="pulse-ring" style={{ width: "36px", height: "36px", animationDelay: "0.8s" }} />
        <div style={{
          width: "44px", height: "44px",
          borderRadius: "12px",
          background: `linear-gradient(135deg, ${T.accent}, #d97706)`,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: "22px", position: "relative", zIndex: 2,
          boxShadow: `0 0 24px ${T.accent}44`,
        }}>
          📡
        </div>
      </div>
      <div>
        <div className="nv-display" style={{ fontSize: "1.55rem", fontWeight: 700, letterSpacing: "-0.02em", lineHeight: 1 }}>
          NagarVani
        </div>
        <div style={{ fontSize: "0.68rem", color: T.textMuted, letterSpacing: "0.12em", textTransform: "uppercase", marginTop: "2px", fontFamily: "Space Grotesk" }}>
          नगरवाणी · Voice of the City
        </div>
      </div>
    </div>
  );
}

function StatCard({ label, value, color, icon }) {
  return (
    <div style={{
      background: T.card,
      border: `1px solid ${T.border}`,
      borderRadius: "14px",
      padding: "1.1rem 1rem",
      textAlign: "center",
      position: "relative",
      overflow: "hidden",
    }}>
      <div style={{
        position: "absolute", top: 0, left: 0, right: 0, height: "3px",
        background: color,
      }} />
      <div style={{ fontSize: "1.9rem", fontWeight: 700, color, fontFamily: "Space Grotesk", lineHeight: 1.1 }}>
        {value}
      </div>
      <div style={{ color: T.textMuted, fontSize: "0.75rem", marginTop: "4px", fontFamily: "Space Grotesk", letterSpacing: "0.05em" }}>
        {icon} {label}
      </div>
    </div>
  );
}

function Dashboard({ issues }) {
  const total = issues.length;
  const resolved = issues.filter((i) => i.status === "Resolved").length;
  const high = issues.filter((i) => i.severity === "High").length;
  const inProgress = issues.filter((i) => i.status === "In Progress").length;
  const categories = issues.reduce((acc, i) => {
    acc[i.category] = (acc[i.category] || 0) + 1;
    return acc;
  }, {});
  const catIcons = { Pothole: "🕳️", "Water Leak": "💧", "Broken Streetlight": "💡", Garbage: "🗑️", "Damaged Road": "🛣️", Other: "📌" };

  return (
    <div className="fade-in">
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "0.75rem", marginBottom: "1.25rem" }}>
        <StatCard label="Total Reports" value={total} color={T.blue} icon="📊" />
        <StatCard label="Resolved" value={resolved} color={T.green} icon="✅" />
        <StatCard label="High Severity" value={high} color={T.red} icon="🚨" />
        <StatCard label="In Progress" value={inProgress} color={T.accent} icon="⚙️" />
      </div>

      {total > 0 && (
        <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: "14px", padding: "1.25rem" }}>
          <div className="nv-display" style={{ fontSize: "0.8rem", color: T.textMuted, letterSpacing: "0.1em", textTransform: "uppercase", marginBottom: "1rem" }}>
            Issue Breakdown
          </div>
          {Object.entries(categories).sort((a, b) => b[1] - a[1]).map(([cat, count]) => (
            <div key={cat} style={{ marginBottom: "0.75rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "4px" }}>
                <span style={{ fontSize: "0.82rem", color: T.textSecondary }}>
                  {catIcons[cat] || "📌"} {cat}
                </span>
                <span style={{ fontSize: "0.82rem", color: T.accent, fontWeight: 600 }}>{count}</span>
              </div>
              <div className="progress-bar">
                <div className="progress-fill" style={{ width: `${(count / total) * 100}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}

      {total === 0 && (
        <div style={{ textAlign: "center", padding: "3rem", color: T.textMuted }}>
          <div style={{ fontSize: "3rem", marginBottom: "1rem" }}>📊</div>
          <div className="nv-display" style={{ fontSize: "1rem" }}>No data yet</div>
          <div style={{ fontSize: "0.82rem", marginTop: "0.5rem" }}>Submit a report to see analytics here.</div>
        </div>
      )}
    </div>
  );
}

function EscalationTrack({ issue }) {
  const currentLevel = issue.escalationLevel || 0;
  const resolved = issue.status === "Resolved";

  return (
    <div style={{ marginTop: "1rem" }}>
      <div style={{ fontSize: "0.72rem", color: T.textMuted, fontFamily: "Space Grotesk", letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: "8px" }}>
        Escalation Path
      </div>
      <div style={{ display: "flex", alignItems: "flex-start", position: "relative" }}>
        {ESCALATION_LEVELS.map((lvl, i) => {
          const isPast = i < currentLevel;
          const isCurrent = i === currentLevel;
          const color = resolved && i <= currentLevel ? T.green
            : isCurrent ? T.accent
            : isPast ? T.blue
            : T.border;
          return (
            <div key={lvl.level} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", position: "relative" }}>
              {i < ESCALATION_LEVELS.length - 1 && (
                <div style={{
                  position: "absolute", top: "4px", left: "50%", width: "100%", height: "2px",
                  background: i < currentLevel ? T.blue : T.border,
                  zIndex: 0,
                }} />
              )}
              <div style={{
                width: "10px", height: "10px", borderRadius: "50%",
                background: color,
                border: isCurrent ? `2px solid ${T.accent}` : "none",
                boxShadow: isCurrent ? `0 0 8px ${T.accent}` : "none",
                zIndex: 1, position: "relative",
                flexShrink: 0,
              }} />
              <div style={{
                fontSize: "0.6rem", color: isCurrent ? T.accent : T.textMuted,
                textAlign: "center", marginTop: "4px", lineHeight: 1.2,
                fontFamily: "Space Grotesk", fontWeight: isCurrent ? 600 : 400,
              }}>
                {lvl.label.split(" ").join("\n")}
              </div>
            </div>
          );
        })}
      </div>
      {!resolved && (() => {
        const def = ESCALATION_LEVELS[currentLevel];
        const next = ESCALATION_LEVELS[currentLevel + 1];
        if (!next || def.days === null) return (
          <div style={{ marginTop: "8px", fontSize: "0.75rem", color: T.orange }}>🚨 Max escalation reached — State notified</div>
        );
        const since = issue.lastEscalatedAt || issue.timestamp || Date.now();
        const daysLeft = Math.max(def.days - daysSince(since), 0);
        return (
          <div style={{ marginTop: "8px", fontSize: "0.72rem", color: T.textMuted }}>
            {daysLeft > 0
              ? `⏳ Auto-escalates to ${next.label} in ${daysLeft.toFixed(1)}d if unresolved`
              : `⚠️ Overdue — escalates to ${next.label} on next load`}
          </div>
        );
      })()}
      {resolved && (
        <div style={{ marginTop: "8px", fontSize: "0.72rem", color: T.green }}>✅ Issue resolved — pipeline closed</div>
      )}
    </div>
  );
}

function StatusControl({ issue, isAdmin, onStatusChange, updating }) {
  const colors = { Open: T.red, "In Progress": T.accent, Resolved: T.green };
  const color = colors[issue.status] || T.textMuted;

  if (!isAdmin) return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: "5px",
      fontSize: "0.78rem", color, fontFamily: "Space Grotesk", fontWeight: 500,
    }}>
      <span style={{ width: "6px", height: "6px", borderRadius: "50%", background: color, display: "inline-block" }} />
      {issue.status}
    </span>
  );

  return (
    <select
      value={issue.status}
      disabled={updating}
      onChange={(e) => onStatusChange(issue.id, e.target.value)}
      style={{
        padding: "0.35rem 0.6rem", background: T.surface,
        color, border: `1px solid ${color}55`, borderRadius: "8px",
        cursor: updating ? "not-allowed" : "pointer",
        fontSize: "0.78rem", fontFamily: "Space Grotesk", fontWeight: 500,
        outline: "none",
      }}>
      <option>Open</option>
      <option>In Progress</option>
      <option>Resolved</option>
    </select>
  );
}

function IssueCard({ issue, onUpvote, onStatusChange, upvoting, isAdmin, updatingStatus }) {
  const sevColor = { High: T.severityHigh, Medium: T.severityMed, Low: T.severityLow };
  const color = sevColor[issue.severity] || T.textMuted;
  const catIcons = { Pothole: "🕳️", "Water Leak": "💧", "Broken Streetlight": "💡", Garbage: "🗑️", "Damaged Road": "🛣️", Other: "📌" };

  return (
    <div className="card-hover fade-in" style={{
      background: T.card,
      border: `1px solid ${T.border}`,
      borderRadius: "16px",
      marginBottom: "1rem",
      overflow: "hidden",
    }}>
      {/* Top accent stripe */}
      <div style={{ height: "3px", background: color }} />

      {/* Image */}
      {issue.image ? (
        <img src={issue.image} alt="issue"
          style={{ width: "100%", maxHeight: "200px", objectFit: "cover" }}
          onError={(e) => { e.target.style.display = "none"; }}
        />
      ) : (
        <div style={{
          width: "100%", height: "70px",
          background: `linear-gradient(135deg, ${T.surface}, ${T.card})`,
          display: "flex", alignItems: "center", justifyContent: "center",
          fontSize: "1.5rem", color: T.textMuted,
        }}>
          {catIcons[issue.category] || "📷"}
        </div>
      )}

      <div style={{ padding: "1rem" }}>
        {/* Header row */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.6rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span style={{ fontSize: "1.1rem" }}>{catIcons[issue.category] || "📌"}</span>
            <span className="nv-display" style={{ fontWeight: 600, fontSize: "0.95rem" }}>{issue.category}</span>
          </div>
          <span className="severity-badge" style={{
            background: `${color}20`,
            color,
            border: `1px solid ${color}44`,
          }}>
            {issue.severity}
          </span>
        </div>

        {/* Time */}
        <div style={{ fontSize: "0.72rem", color: T.textMuted, marginBottom: "0.5rem", fontFamily: "Space Grotesk" }}>
          🕐 {issue.time}
        </div>

        {/* Duplicate badge */}
        {issue.reportCount > 1 && (
          <div className="report-count-badge" style={{ marginBottom: "0.6rem" }}>
            🤖 {issue.reportCount} citizens confirmed this issue
          </div>
        )}

        <p style={{ color: T.textSecondary, fontSize: "0.85rem", lineHeight: 1.5, marginBottom: "0.6rem" }}>
          {issue.description}
        </p>

        <p style={{ color: T.blue, fontSize: "0.8rem", marginBottom: "0.5rem" }}>
          📍 {issue.address || (issue.location ? `${issue.location.lat.toFixed(4)}, ${issue.location.lng.toFixed(4)}` : "Location unavailable")}
        </p>

        {/* Action & Dept */}
        <div style={{ background: T.surface, borderRadius: "10px", padding: "0.6rem 0.75rem", marginBottom: "0.5rem" }}>
          <div style={{ fontSize: "0.78rem", color: T.textMuted, marginBottom: "2px", fontFamily: "Space Grotesk", letterSpacing: "0.06em", textTransform: "uppercase" }}>Action</div>
          <div style={{ fontSize: "0.82rem", color: T.textPrimary }}>{issue.action}</div>
        </div>
        <div style={{ background: T.surface, borderRadius: "10px", padding: "0.6rem 0.75rem", marginBottom: "0.75rem" }}>
          <div style={{ fontSize: "0.78rem", color: T.textMuted, marginBottom: "2px", fontFamily: "Space Grotesk", letterSpacing: "0.06em", textTransform: "uppercase" }}>Department</div>
          <div style={{ fontSize: "0.82rem", color: T.textPrimary }}>{issue.department}</div>
        </div>

        {/* Map */}
        {issue.location && (
          <iframe title="map" width="100%" height="180"
            style={{ borderRadius: "10px", marginBottom: "0.75rem", border: "none", display: "block" }}
            src={`https://maps.google.com/maps?q=${issue.location.lat},${issue.location.lng}&z=15&output=embed`}
          />
        )}

        <ActionPlan issue={issue} />
        <EscalationTrack issue={issue} />

        {/* Footer */}
        <div style={{ display: "flex", gap: "0.75rem", marginTop: "0.75rem", alignItems: "center", flexWrap: "wrap" }}>
          <button
            className="btn-ghost"
            onClick={() => onUpvote(issue.id)}
            disabled={upvoting}
            style={{ padding: "0.4rem 0.9rem", fontSize: "0.8rem" }}>
            👍 {issue.upvotes || 0}
          </button>
          <StatusControl issue={issue} isAdmin={isAdmin} onStatusChange={onStatusChange} updating={updatingStatus} />
        </div>
      </div>
    </div>
  );
}

function Spinner() {
  return (
    <div style={{ textAlign: "center", padding: "2.5rem" }}>
      <div style={{
        width: "44px", height: "44px",
        border: `3px solid ${T.border}`,
        borderTop: `3px solid ${T.accent}`,
        borderRadius: "50%",
        margin: "0 auto",
      }} className="spin" />
      <p style={{ color: T.textMuted, marginTop: "1rem", fontSize: "0.85rem", fontFamily: "Space Grotesk" }}>
        AI is analyzing your report…
      </p>
    </div>
  );
}

function AdminLogin() {
  const [mode, setMode] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function handleSubmit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") {
        await signInWithEmailAndPassword(auth, email, password);
      } else {
        await createUserWithEmailAndPassword(auth, email, password);
      }
    } catch (e) {
      setError(e.message.replace("Firebase: ", ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fade-in" style={{
      background: T.card, border: `1px solid ${T.border}`,
      borderRadius: "16px", padding: "1.75rem",
      maxWidth: "360px", margin: "1rem auto",
    }}>
      <div style={{ textAlign: "center", marginBottom: "1.5rem" }}>
        <div style={{ fontSize: "2rem", marginBottom: "0.5rem" }}>🔐</div>
        <div className="nv-display" style={{ fontSize: "1.2rem", fontWeight: 700 }}>
          Admin {mode === "login" ? "Login" : "Sign Up"}
        </div>
        <div style={{ fontSize: "0.78rem", color: T.textMuted, marginTop: "4px" }}>
          Verified administrators only
        </div>
      </div>

      <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "0.75rem" }}>
        <input type="email" required placeholder="Email address" value={email}
          onChange={(e) => setEmail(e.target.value)} className="input-field" />
        <input type="password" required placeholder="Password" value={password}
          onChange={(e) => setPassword(e.target.value)} className="input-field" />
        {error && (
          <div style={{ background: `${T.red}18`, border: `1px solid ${T.red}44`, borderRadius: "8px", padding: "0.6rem 0.8rem", fontSize: "0.78rem", color: "#fca5a5" }}>
            ❌ {error}
          </div>
        )}
        <button type="submit" disabled={busy} className="btn-accent" style={{ padding: "0.75rem", fontSize: "0.9rem" }}>
          {busy ? "Please wait…" : mode === "login" ? "Log In" : "Create Account"}
        </button>
      </form>
      <p style={{ textAlign: "center", fontSize: "0.78rem", color: T.textMuted, marginTop: "1rem" }}>
        {mode === "login" ? "Need an account? " : "Have an account? "}
        <button onClick={() => { setMode(mode === "login" ? "signup" : "login"); setError(null); }}
          style={{ background: "none", border: "none", color: T.accent, cursor: "pointer", fontSize: "0.78rem", padding: 0 }}>
          {mode === "login" ? "Sign up" : "Log in"}
        </button>
      </p>
      <p style={{ textAlign: "center", fontSize: "0.72rem", color: T.textMuted, marginTop: "0.75rem", lineHeight: 1.5 }}>
        New accounts need their UID added to Firestore's "admins" collection by an existing administrator.
      </p>
    </div>
  );
}

// ─── Main App ─────────────────────────────────────────────────────────────────

function App() {
  const [image, setImage] = useState(null);
  const [imageBase64, setImageBase64] = useState(null);
  const [loading, setLoading] = useState(false);
  const [location, setLocation] = useState(null);
  const [issues, setIssues] = useState([]);
  const [tab, setTab] = useState("report");
  const [listening, setListening] = useState(false);
  const [voiceText, setVoiceText] = useState("");
  const [voiceLang, setVoiceLang] = useState("hi-IN");
  const [error, setError] = useState(null);
  const [showResolved, setShowResolved] = useState(false);
  const [pendingUpvotes, setPendingUpvotes] = useState({});
  const [pendingStatusUpdates, setPendingStatusUpdates] = useState({});
  const [user, setUser] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const submittingRef = useRef(false);
  const escalationCheckedRef = useRef(false);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser) {
        try {
          const adminDoc = await getDoc(doc(db, "admins", firebaseUser.uid));
          setIsAdmin(adminDoc.exists());
        } catch (e) {
          setIsAdmin(false);
        }
      } else {
        setIsAdmin(false);
      }
      setAuthChecked(true);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    const unsub = onSnapshot(
      collection(db, "issues"),
      (snapshot) => {
        const data = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
        data.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        setIssues(data);
        if (!escalationCheckedRef.current) {
          escalationCheckedRef.current = true;
          checkOverdueEscalations(data);
        }
      },
      (err) => console.error("Firestore listener error:", err)
    );
    return () => unsub();
  }, []);

  async function checkOverdueEscalations(currentIssues) {
    for (const issue of currentIssues) {
      if (issue.status === "Resolved") continue;
      const currentLevel = issue.escalationLevel || 0;
      const currentDef = ESCALATION_LEVELS[currentLevel];
      const nextLevel = ESCALATION_LEVELS[currentLevel + 1];
      if (!nextLevel || currentDef.days === null) continue;
      const since = issue.lastEscalatedAt || issue.timestamp || Date.now();
      if (daysSince(since) < currentDef.days) continue;
      try {
        const updates = { escalationLevel: currentLevel + 1, lastEscalatedAt: Date.now() };
        if (currentLevel === 0) updates.status = "In Progress";
        await updateDoc(doc(db, "issues", issue.id), updates);
        await sendEmail({ ...issue, escalationLevel: currentLevel + 1 }, currentLevel + 1, true);
      } catch (e) {
        console.error("Auto-escalation failed for", issue.id, e);
      }
    }
  }

  function handleImageFile(file) {
    if (!file) return;
    setImage(URL.createObjectURL(file));
    const reader = new FileReader();
    reader.onloadend = () => setImageBase64(reader.result.split(",")[1]);
    reader.readAsDataURL(file);
  }

  function handleDrop(e) {
    e.preventDefault();
    setDragOver(false);
    handleImageFile(e.dataTransfer.files[0]);
  }

  function getLocation() {
    navigator.geolocation.getCurrentPosition(
      (pos) => setLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => alert("Please allow location access to continue.")
    );
  }

  function startVoice() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return alert("Use Chrome for voice input.");
    const recognition = new SpeechRecognition();
    recognition.lang = voiceLang;
    recognition.interimResults = false;
    recognition.onstart = () => setListening(true);
    recognition.onresult = (e) => { setVoiceText(e.results[0][0].transcript); setListening(false); };
    recognition.onerror = () => setListening(false);
    recognition.start();
  }

  async function sendEmail(issue, escalationLevel, isAutoEscalation = false) {
    const levelName = ESCALATION_LEVELS[escalationLevel].label;
    const complaintText = isAutoEscalation
      ? `AUTO-ESCALATION: Complaint regarding ${issue.category} was NOT resolved at ${ESCALATION_LEVELS[escalationLevel - 1].label}. Auto-escalated to ${levelName}.`
      : `New complaint regarding ${issue.category}.`;
    await emailjs.send(
      import.meta.env.VITE_EMAILJS_SERVICE_ID,
      import.meta.env.VITE_EMAILJS_TEMPLATE_ID,
      {
        name: "NagarVani",
        email: "noreply@nagarvani.app",
        title: `${isAutoEscalation ? "🚨 AUTO ESCALATION — " : ""}Issue Report - ${issue.category}`,
        category: issue.category, severity: issue.severity,
        description: issue.description,
        location: issue.address || `${issue.location?.lat?.toFixed(4)}, ${issue.location?.lng?.toFixed(4)}`,
        time: issue.time, action: issue.action, department: issue.department,
        escalation_level: levelName, complaint_text: complaintText, message: complaintText,
      },
      import.meta.env.VITE_EMAILJS_PUBLIC_KEY
    );
  }

  async function analyzeIssue() {
    if (submittingRef.current) return;
    if (!imageBase64) return alert("Please upload a photo of the issue.");
    if (!location) return alert("Please enable location first.");
    submittingRef.current = true;
    setLoading(true);
    setError(null);

    try {
      const address = await getAddress(location.lat, location.lng);
      const nearbyOpenIssues = issues.filter((existing) => {
        if (existing.status === "Resolved") return false;
        if (!existing.location) return false;
        return getDistance(location.lat, location.lng, existing.location.lat, existing.location.lng) < DUPLICATE_RADIUS_KM;
      });

      const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash" });
      const prompt = `You are an AI for a community issue reporting app in India.
${voiceText ? `Citizen described the issue as: "${voiceText}"` : ""}
Analyze this image and respond ONLY in this JSON format, nothing else:
{
  "category": "Pothole/Water Leak/Broken Streetlight/Garbage/Damaged Road/Other",
  "severity": "Low/Medium/High",
  "description": "One line describing what you see",
  "action": "Specific action citizens should take",
  "department": "Exact govt department to contact in India"
}`;

      const geminiRes = await model.generateContent([
        prompt,
        { inlineData: { mimeType: "image/jpeg", data: imageBase64 } },
      ]);

      const parsed = safeParseJSON(geminiRes.response.text());
      const autoMatch = nearbyOpenIssues.find((e) => e.category === parsed.category);
      const sameCategoryOpen = !autoMatch
        ? issues.filter((e) => {
            if (e.status === "Resolved") return false;
            if (e.category !== parsed.category) return false;
            if (!e.location) return false;
            return getDistance(location.lat, location.lng, e.location.lat, e.location.lng) < CITY_RADIUS_KM;
          })
        : [];

      let duplicate = autoMatch || null;

      if (!duplicate && sameCategoryOpen.length > 0) {
        const list = sameCategoryOpen.map((e, i) => `${i + 1}. ${e.address || "Unknown"} (${e.time})`).join("\n");
        const isDuplicate = window.confirm(
          `${sameCategoryOpen.length} open "${parsed.category}" report(s) exist nearby:\n\n${list}\n\nIs this the SAME issue? OK = yes (adds confirmation), Cancel = new report.`
        );
        if (isDuplicate) {
          duplicate = sameCategoryOpen.length === 1 ? sameCategoryOpen[0] : (() => {
            const choice = window.prompt(`Which one? Enter number (1–${sameCategoryOpen.length}):\n\n${list}`);
            return sameCategoryOpen[parseInt(choice, 10) - 1] || null;
          })();
        }
      }

      if (duplicate) {
        await updateDoc(doc(db, "issues", duplicate.id), { upvotes: increment(1), reportCount: increment(1) });
        alert(`✅ Your confirmation added to existing report (${(duplicate.reportCount || 1) + 1} total).`);
        setImage(null); setImageBase64(null); setVoiceText(""); setTab("feed");
        return;
      }

      const firestoreIssue = {
        ...parsed, location, address, upvotes: 0, reportCount: 1, status: "Open",
        time: new Date().toLocaleTimeString(), timestamp: Date.now(),
        escalationLevel: 0, lastEscalatedAt: Date.now(), voiceDescription: voiceText || "",
      };

      const docRef = await addDoc(collection(db, "issues"), firestoreIssue);
      sendEmail({ ...firestoreIssue, id: docRef.id }, 0).catch(e => console.log("Email failed:", e));
      alert("✅ Issue reported! Ward Office has been notified.");
      setImage(null); setImageBase64(null); setVoiceText(""); setTab("feed");

    } catch (e) {
      console.error(e);
      setError(e.message || "Something went wrong. Please try again.");
    } finally {
      setLoading(false);
      submittingRef.current = false;
    }
  }

  async function upvote(id) {
    if (pendingUpvotes[id]) return;
    setPendingUpvotes((prev) => ({ ...prev, [id]: true }));
    setIssues((prev) => prev.map((i) => (i.id === id ? { ...i, upvotes: (i.upvotes || 0) + 1 } : i)));
    try {
      await updateDoc(doc(db, "issues", id), { upvotes: increment(1) });
    } catch (e) {
      setIssues((prev) => prev.map((i) => (i.id === id ? { ...i, upvotes: Math.max((i.upvotes || 1) - 1, 0) } : i)));
      alert("Upvote failed, try again.");
    } finally {
      setPendingUpvotes((prev) => { const n = { ...prev }; delete n[id]; return n; });
    }
  }

  async function changeStatus(id, status) {
    if (!isAdmin || pendingStatusUpdates[id]) return;
    setPendingStatusUpdates((prev) => ({ ...prev, [id]: true }));
    try {
      await updateDoc(doc(db, "issues", id), { status });
    } catch (e) {
      alert("Status update failed: " + e.message);
    } finally {
      setPendingStatusUpdates((prev) => { const n = { ...prev }; delete n[id]; return n; });
    }
  }

  const visibleIssues = showResolved ? issues : issues.filter((i) => i.status !== "Resolved");

  const LANGS = [
    ["hi-IN","🇮🇳 Hindi"], ["mr-IN","Marathi"], ["ta-IN","Tamil"],
    ["te-IN","Telugu"], ["kn-IN","Kannada"], ["gu-IN","Gujarati"],
    ["pa-IN","Punjabi"], ["en-IN","English (Indian)"],
  ];

  return (
    <>
      <style>{globalCSS}</style>
      <div style={{ maxWidth: "640px", margin: "0 auto", padding: "1.5rem 1rem 3rem", minHeight: "100vh" }}>

        {/* Header */}
        <div style={{ marginBottom: "1.75rem", paddingBottom: "1.25rem", borderBottom: `1px solid ${T.border}` }}>
          <Logo />
        </div>

        {/* Nav */}
        <div style={{ display: "flex", gap: "0.5rem", marginBottom: "1.5rem" }}>
          {["report", "feed", "dashboard", "admin"].map((t) => (
            <button key={t}
              className={`tab-btn ${tab === t ? "active" : ""}`}
              onClick={() => setTab(t)}>
              {t === "report" ? "📸 Report"
                : t === "feed" ? `📋 Feed (${visibleIssues.length})`
                : t === "dashboard" ? "📊 Stats"
                : isAdmin ? "🛡️ Admin" : "🔐 Login"}
            </button>
          ))}
        </div>

        {/* Report Tab */}
        {tab === "report" && (
          <div className="fade-in">
            {/* Image upload */}
            <div
              className="file-upload-area"
              style={{ borderColor: dragOver ? T.accent : T.border, background: dragOver ? T.accentDim : T.surface }}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              onClick={() => document.getElementById("nv-file-input").click()}
            >
              {image ? (
                <img src={image} alt="preview" style={{ width: "100%", borderRadius: "10px", display: "block" }} />
              ) : (
                <>
                  <div style={{ fontSize: "2.5rem", marginBottom: "0.5rem" }}>📷</div>
                  <div className="nv-display" style={{ fontWeight: 600, fontSize: "0.95rem", color: T.textPrimary, marginBottom: "4px" }}>
                    Drop a photo here, or click to browse
                  </div>
                  <div style={{ fontSize: "0.78rem", color: T.textMuted }}>JPG, PNG, WEBP supported</div>
                </>
              )}
              <input id="nv-file-input" type="file" accept="image/*" style={{ display: "none" }}
                onChange={(e) => handleImageFile(e.target.files[0])} />
            </div>

            {/* Voice */}
            <div style={{ marginTop: "0.75rem", display: "flex", gap: "0.5rem" }}>
              <select value={voiceLang} onChange={(e) => setVoiceLang(e.target.value)} className="input-field" style={{ flex: "0 0 auto", width: "auto" }}>
                {LANGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <button onClick={startVoice} disabled={listening}
                style={{
                  flex: 1, padding: "0.7rem 1rem",
                  background: listening ? `${T.red}22` : T.surface,
                  border: `1px solid ${listening ? T.red : T.border}`,
                  color: listening ? T.red : T.textSecondary,
                  borderRadius: "10px", cursor: "pointer",
                  fontSize: "0.82rem", fontFamily: "Inter",
                  transition: "all 0.2s",
                }}>
                {listening ? "🎙️ Listening…" : "🎤 Describe in your language (optional)"}
              </button>
            </div>

            {voiceText && (
              <div style={{ background: `${T.green}15`, border: `1px solid ${T.green}33`, borderRadius: "8px", padding: "0.6rem 0.75rem", marginTop: "0.5rem", fontSize: "0.82rem", color: T.green }}>
                ✅ Heard: "{voiceText}"
              </div>
            )}

            {error && (
              <div style={{ background: `${T.red}15`, border: `1px solid ${T.red}44`, borderRadius: "8px", padding: "0.75rem", marginTop: "0.75rem", color: "#fca5a5", fontSize: "0.82rem" }}>
                ❌ {error}
              </div>
            )}

            {/* Action buttons */}
            {loading ? <div style={{ marginTop: "1rem" }}><Spinner /></div> : (
              <div style={{ display: "flex", gap: "0.75rem", marginTop: "1rem" }}>
                <button onClick={getLocation} className="btn-ghost"
                  style={{
                    flex: 1, padding: "0.75rem",
                    borderColor: location ? `${T.green}66` : T.border,
                    color: location ? T.green : T.textSecondary,
                    fontSize: "0.85rem",
                  }}>
                  📍 {location ? `${location.lat.toFixed(3)}, ${location.lng.toFixed(3)}` : "Enable Location"}
                </button>
                <button onClick={analyzeIssue} disabled={loading} className="btn-accent"
                  style={{ flex: 1, padding: "0.75rem", fontSize: "0.9rem" }}>
                  Report Issue 🚨
                </button>
              </div>
            )}

            {/* How it works */}
            <div style={{ marginTop: "1.5rem", background: T.card, border: `1px solid ${T.border}`, borderRadius: "14px", padding: "1rem" }}>
              <div className="nv-display" style={{ fontSize: "0.72rem", color: T.textMuted, letterSpacing: "0.1em", textTransform: "uppercase", marginBottom: "0.75rem" }}>
                How NagarVani Works
              </div>
              {[
                ["📷", "Photograph the issue"],
                ["🤖", "AI identifies & categorizes it"],
                ["📬", "Ward Office gets an automatic alert"],
                ["⬆️", "Auto-escalates if ignored for 3+ days"],
              ].map(([icon, text]) => (
                <div key={text} style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "0.5rem" }}>
                  <span style={{ fontSize: "1.1rem", width: "24px", textAlign: "center" }}>{icon}</span>
                  <span style={{ fontSize: "0.82rem", color: T.textSecondary }}>{text}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Feed Tab */}
        {tab === "feed" && (
          <div className="fade-in">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "1rem" }}>
              <div className="nv-display" style={{ fontSize: "0.8rem", color: T.textMuted, letterSpacing: "0.1em", textTransform: "uppercase" }}>
                {visibleIssues.length} active issue{visibleIssues.length !== 1 ? "s" : ""}
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: "0.4rem", cursor: "pointer", fontSize: "0.78rem", color: T.textMuted }}>
                <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
                Show resolved
              </label>
            </div>
            {visibleIssues.length === 0 ? (
              <div style={{ textAlign: "center", padding: "4rem 2rem", color: T.textMuted }}>
                <div style={{ fontSize: "3rem", marginBottom: "1rem" }}>🌆</div>
                <div className="nv-display" style={{ fontSize: "1rem", marginBottom: "0.5rem" }}>No issues reported yet</div>
                <div style={{ fontSize: "0.82rem" }}>Be the first to make your city better.</div>
              </div>
            ) : visibleIssues.map((issue) => (
              <IssueCard
                key={issue.id} issue={issue}
                onUpvote={upvote} onStatusChange={changeStatus}
                upvoting={!!pendingUpvotes[issue.id]}
                isAdmin={isAdmin}
                updatingStatus={!!pendingStatusUpdates[issue.id]}
              />
            ))}
          </div>
        )}

        {/* Dashboard Tab */}
        {tab === "dashboard" && <Dashboard issues={issues} />}

        {/* Admin Tab */}
        {tab === "admin" && (
          <div className="fade-in">
            {!authChecked ? (
              <p style={{ textAlign: "center", color: T.textMuted, padding: "2rem" }}>Checking credentials…</p>
            ) : !user ? (
              <AdminLogin />
            ) : !isAdmin ? (
              <div style={{ background: T.card, border: `1px solid ${T.border}`, borderRadius: "16px", padding: "1.75rem", textAlign: "center", maxWidth: "360px", margin: "1rem auto" }}>
                <div style={{ fontSize: "2rem", marginBottom: "0.75rem" }}>⚠️</div>
                <div className="nv-display" style={{ fontWeight: 600, marginBottom: "0.5rem" }}>Not an Admin</div>
                <p style={{ color: T.textSecondary, fontSize: "0.85rem", marginBottom: "0.5rem" }}>
                  Logged in as <b style={{ color: T.textPrimary }}>{user.email}</b>, but admin access hasn't been granted yet.
                </p>
                <p style={{ color: T.textMuted, fontSize: "0.78rem", marginBottom: "1rem" }}>
                  Ask an admin to add your UID to Firestore's "admins" collection.
                </p>
                <button onClick={() => signOut(auth)} className="btn-ghost" style={{ padding: "0.6rem 1.2rem", fontSize: "0.85rem" }}>
                  Log Out
                </button>
              </div>
            ) : (
              <div style={{ background: T.card, border: `1px solid ${T.green}44`, borderRadius: "16px", padding: "1.5rem", maxWidth: "360px", margin: "0 auto" }}>
                <div style={{ display: "flex", alignItems: "center", gap: "0.75rem", marginBottom: "1rem" }}>
                  <div style={{ width: "36px", height: "36px", borderRadius: "50%", background: `${T.green}22`, border: `1px solid ${T.green}66`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: "1rem" }}>✅</div>
                  <div>
                    <div className="nv-display" style={{ fontWeight: 600, fontSize: "0.9rem" }}>Admin Active</div>
                    <div style={{ fontSize: "0.75rem", color: T.textMuted }}>{user.email}</div>
                  </div>
                </div>
                <p style={{ color: T.textSecondary, fontSize: "0.82rem", marginBottom: "1rem", lineHeight: 1.5 }}>
                  You can change issue status to "Resolved" from the Feed tab. Status dropdowns are visible only to you.
                </p>
                <button onClick={() => signOut(auth)} className="btn-ghost" style={{ padding: "0.6rem 1.2rem", fontSize: "0.82rem" }}>
                  Log Out
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
}

export default App;
