const FRAUD_SERVICE_URL = process.env.FRAUD_SERVICE_URL ?? "http://localhost:8082";

export interface FraudRisk {
  id_number: string;
  risk: "low" | "medium" | "high";
}

export async function getFraudRisk(
  idNumber: string,
  forwardHeaders: Record<string, string> = {}
): Promise<FraudRisk | null> {
  const res = await fetch(`${FRAUD_SERVICE_URL}/fraud/${encodeURIComponent(idNumber)}`, { headers: forwardHeaders });

  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`fraud-check-service responded ${res.status}`);

  return (await res.json()) as FraudRisk;
}
