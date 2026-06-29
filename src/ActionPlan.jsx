import { useState } from "react";
import { GoogleGenerativeAI } from "@google/generative-ai";

const genAI = new GoogleGenerativeAI(import.meta.env.VITE_GEMINI_API_KEY);

export function ActionPlan({ issue }) {
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(false);

  async function generatePlan() {
    setLoading(true);
    const model = genAI.getGenerativeModel({ model: "gemini-2.5-flash-lite" });

    const prompt = `You are a civic action assistant in India.
A community issue has been reported:
- Category: ${issue.category}
- Severity: ${issue.severity}
- Description: ${issue.description}
- Location: ${issue.location.lat}, ${issue.location.lng}

Generate a detailed action plan. Respond ONLY in this JSON format:
{
  "estimatedFixTime": "e.g. 3-5 days",
  "helplineNumber": "Real Indian helpline number for this issue type",
  "steps": [
    "Step 1: ...",
    "Step 2: ...",
    "Step 3: ..."
  ],
  "escalationPath": "If not resolved in X days, contact Y"
}`;

    const res = await model.generateContent(prompt);
    const clean = res.response.text().replace(/```json|```/g, "").trim();
    setPlan(JSON.parse(clean));
    setLoading(false);
  }

  return (
    <div style={{ marginTop: "0.75rem" }}>
      {!plan && (
        <button onClick={generatePlan} disabled={loading}
          style={{ padding: "0.4rem 1rem", background: "#7c3aed", color: "white", border: "none", borderRadius: "8px", cursor: "pointer", width: "100%" }}>
          {loading ? "Generating Plan... 🤖" : "🤖 Generate AI Action Plan"}
        </button>
      )}

      {plan && (
        <div style={{ background: "#0f0f0f", borderRadius: "8px", padding: "1rem", marginTop: "0.5rem" }}>
          <h4 style={{ color: "#7c3aed", margin: "0 0 0.75rem" }}>🤖 AI Action Plan</h4>
          <p style={{ fontSize: "0.85rem" }}>⏱️ <b>Est. Fix Time:</b> {plan.estimatedFixTime}</p>
          <p style={{ fontSize: "0.85rem" }}>📞 <b>Helpline:</b> {plan.helplineNumber}</p>
          <div style={{ margin: "0.5rem 0" }}>
            {plan.steps.map((step, i) => (
              <p key={i} style={{ fontSize: "0.85rem", color: "#aaa", margin: "0.3rem 0" }}>• {step}</p>
            ))}
          </div>
          <p style={{ fontSize: "0.85rem", color: "#f59e0b" }}>⚠️ <b>Escalation:</b> {plan.escalationPath}</p>
        </div>
      )}
    </div>
  );
}