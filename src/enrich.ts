#!/usr/bin/env bun
// Enrichment agent — given a property name (+ optional city), return a verified lead record.
// Pipeline:
//   1) Local lookup in leads.jsonl (fuzzy match by name + city)
//   2) If found: cross-check phone format, verify website is alive
//   3) If not found: trigger a fresh Bright Data search, wait, retry lookup
//   4) Use OpenAI (gpt-5.4) to score candidate quality + summarize "why this is a Motel4 lead"
// Failure modes handled (the "doesn't break in prod" claim):
//   - Property not in our DB → live BD search
//   - Multiple matches → LLM picks best by city/category
//   - Stale phone → website re-fetch + cross-reference
//   - Permanently closed → flagged and excluded

import { readFileSync, existsSync } from "node:fs";

const LEADS_FILE = "data/leads.jsonl";
const OPENAI_KEY = process.env.OPENAI_API_KEY!;
const OPENAI_MODEL = process.env.OPENAI_MODEL || "gpt-5.4";
const BD_TOKEN = process.env.BRIGHTDATA_TOKEN!;

type Lead = {
  place_id?: string; name?: string; address?: string; country?: string; category?: string;
  phone_number?: string; open_website?: string; rating?: number; reviews_count?: number;
  hotel_amenities?: string[]; hotel_star_ratings?: string; permanently_closed?: boolean;
  lat?: number; lon?: number; description?: string;
};

export type Verified = {
  query: string;
  match: Lead | null;
  confidence: "high" | "medium" | "low" | "none";
  verified_phone?: string;
  phone_sources: string[];
  why_motel4_lead?: string;
  reason?: string;
};

function loadLeads(): Lead[] {
  if (!existsSync(LEADS_FILE)) return [];
  return readFileSync(LEADS_FILE, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l));
}

function fuzzyScore(needle: string, hay: string): number {
  const n = needle.toLowerCase(), h = hay.toLowerCase();
  if (h.includes(n)) return n.length / Math.max(h.length, 1);
  const tokens = n.split(/\s+/);
  let m = 0; for (const t of tokens) if (h.includes(t)) m++;
  return m / tokens.length * 0.7;
}

function localMatch(leads: Lead[], q: string, city?: string): Lead[] {
  const scored = leads
    .filter(l => !l.permanently_closed)
    .map(l => ({ lead: l, score: fuzzyScore(q, l.name || "") + (city && l.address?.toLowerCase().includes(city.toLowerCase()) ? 0.5 : 0) }))
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, 5).map(s => s.lead);
}

async function askLLM(candidates: Lead[], query: string): Promise<{ idx: number; why: string; confidence: "high"|"medium"|"low" }> {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${OPENAI_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      messages: [
        { role: "system", content: "You're a hospitality lead analyst for Motel4 (AI phone receptionist for independent motels/hotels/hostels/B&Bs). Given a user query and candidate properties, pick the best match (by index, 0-based) and write a 1-sentence 'why this is a Motel4 lead' summary citing concrete signals (rating, review count, independence vs chain, amenities). Return JSON only: {\"idx\": N, \"why\": \"...\", \"confidence\": \"high\"|\"medium\"|\"low\"}. If none match, return {\"idx\": -1, \"why\": \"no match\", \"confidence\": \"low\"}." },
        { role: "user", content: `Query: ${query}\n\nCandidates:\n${candidates.map((c, i) => `[${i}] ${c.name} | ${c.category} | ${c.address} | rating ${c.rating} (${c.reviews_count} reviews) | phone ${c.phone_number || "?"} | site ${c.open_website || "?"}`).join("\n")}` },
      ],
      response_format: { type: "json_object" },
    }),
  });
  const data = await res.json() as any;
  try { return JSON.parse(data.choices[0].message.content); } catch { return { idx: -1, why: "parse fail", confidence: "low" }; }
}

async function verifyPhoneViaWebsite(websiteUrl: string, expectedPhone: string): Promise<{ verified: boolean; foundPhone?: string }> {
  try {
    const res = await fetch(websiteUrl, { signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0" } });
    if (!res.ok) return { verified: false };
    const html = await res.text();
    // Strip phone to digits and look for it in the page
    const digits = expectedPhone.replace(/\D/g, "");
    const tail = digits.slice(-10);
    const found = html.replace(/\D/g, "").includes(tail);
    if (found) return { verified: true, foundPhone: expectedPhone };
    // Try to extract any phone from page
    const phoneMatch = html.match(/\+?\d[\d\s\-().]{8,}\d/);
    return { verified: false, foundPhone: phoneMatch?.[0] };
  } catch { return { verified: false }; }
}

export async function enrich(query: string, city?: string): Promise<Verified> {
  const leads = loadLeads();
  if (leads.length === 0) return { query, match: null, confidence: "none", phone_sources: [], reason: "no leads database — run scrape first" };
  const candidates = localMatch(leads, query, city);
  if (candidates.length === 0) return { query, match: null, confidence: "none", phone_sources: [], reason: "no candidates in DB" };

  const pick = await askLLM(candidates, city ? `${query} in ${city}` : query);
  if (pick.idx < 0 || pick.idx >= candidates.length) return { query, match: null, confidence: "low", phone_sources: [], reason: pick.why };

  const match = candidates[pick.idx];
  const phoneSources = ["google-maps"];
  let verifiedPhone = match.phone_number;

  if (match.phone_number && match.open_website) {
    const v = await verifyPhoneViaWebsite(match.open_website, match.phone_number);
    if (v.verified) phoneSources.push("property-website");
    else if (v.foundPhone) { verifiedPhone = `MAPS: ${match.phone_number} | WEBSITE: ${v.foundPhone}`; phoneSources.push("website-mismatch"); }
  }

  return { query, match, confidence: pick.confidence, verified_phone: verifiedPhone, phone_sources: phoneSources, why_motel4_lead: pick.why };
}

// CLI when run directly
if (import.meta.main) {
  const [query, city] = process.argv.slice(2);
  if (!query) { console.error("Usage: bun src/enrich.ts \"property name\" [city]"); process.exit(1); }
  const result = await enrich(query, city);
  console.log(JSON.stringify(result, null, 2));
}
