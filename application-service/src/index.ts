import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { getCreditScore } from "./creditClient.js";
import { getFraudRisk } from "./fraudClient.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = process.env.PORT ?? "3000";

// Max loan amount approvable for a given credit score, before factoring in fraud risk.
function maxAmountForScore(score: number): number {
  if (score >= 750) return 50_000;
  if (score >= 650) return 15_000;
  if (score >= 550) return 5_000;
  return 0;
}

function maxApprovableAmount(score: number, risk: "low" | "medium" | "high"): number {
  if (risk === "high") return 0;
  const base = maxAmountForScore(score);
  return risk === "medium" ? base / 2 : base;
}

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

app.get("/health", (_req, res) => {
  res.sendStatus(200);
});

// W3C context headers are forwarded to downstream services so that a mirrord
// session key set on the inbound request keeps identifying the same session on
// every hop it reaches.
const SESSION_HEADERS = ["baggage", "tracestate", "traceparent"];

function sessionHeaders(req: express.Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of SESSION_HEADERS) {
    const value = req.headers[name];
    if (typeof value === "string") out[name] = value;
  }
  return out;
}

app.post("/apply", async (req, res) => {
  const idNumber = String(req.body?.id_number ?? "").trim();
  const requestedAmount = Number(req.body?.amount);

  if (!idNumber) {
    res.status(400).json({ error: "id_number is required" });
    return;
  }
  // Ids are numeric. Rejecting anything else keeps a request-controlled value out of
  // the URLs the downstream clients build, which would otherwise be a server-side
  // request forgery risk. Those clients encode the value as well.
  if (!/^[0-9]{1,32}$/.test(idNumber)) {
    res.status(400).json({ error: "id_number must be digits" });
    return;
  }
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    res.status(400).json({ error: "amount must be a positive number" });
    return;
  }

  try {
    const forward = sessionHeaders(req);
    const [credit, fraud] = await Promise.all([
      getCreditScore(idNumber, forward),
      getFraudRisk(idNumber, forward),
    ]);

    if (!credit || !fraud) {
      res.status(404).json({ error: `no records found for id_number ${idNumber}` });
      return;
    }

    const maxAmount = maxApprovableAmount(credit.score, fraud.risk);
    const approved = requestedAmount <= maxAmount;

    const reason =
      fraud.risk === "high"
        ? "flagged by fraud check"
        : maxAmount === 0
          ? "credit score too low for any loan"
          : !approved
            ? `requested amount exceeds the $${maxAmount.toLocaleString()} max approved for this credit profile`
            : "meets credit, fraud, and amount criteria";

    res.json({
      id_number: idNumber,
      requested_amount: requestedAmount,
      decision: approved ? "approved" : "denied",
      reason,
      credit_score: credit.score,
      fraud_risk: fraud.risk,
      max_approved_amount: maxAmount,
    });
  } catch (err) {
    console.error("[/apply] failed:", err);
    res.status(502).json({ error: (err as Error).message });
  }
});

app.listen(Number(PORT), "0.0.0.0", () => {
  console.log(`application-service listening on :${PORT}`);
});
