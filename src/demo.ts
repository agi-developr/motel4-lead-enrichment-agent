#!/usr/bin/env bun
// Live demo runner for hackathon judging — feeds 4 pre-loaded queries and prints results.
import { enrich } from "./enrich.ts";

const QUERIES: { q: string; city?: string; label: string }[] = [
  { q: "Redwood Creek Inn", city: "Redwood City", label: "USA motel — production ICP" },
  { q: "Jackson Court", city: "San Francisco", label: "USA B&B — premium ARPU" },
  { q: "Robin Hostel", city: "Dubai", label: "International hostel — multilingual angle" },
  { q: "Sydney Central Inn", city: "Sydney", label: "English-speaking international" },
];

console.log("Motel4 Lead Enrichment Agent — Demo\n" + "=".repeat(60));
for (const { q, city, label } of QUERIES) {
  console.log(`\n▶ ${label}`);
  console.log(`  Query: "${q}"${city ? ` in ${city}` : ""}`);
  const t0 = Date.now();
  const r = await enrich(q, city);
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.match) {
    console.log(`  ✓ Match: ${r.match.name} [${r.match.category}]`);
    console.log(`    ${r.match.address}`);
    console.log(`    📞 ${r.verified_phone || r.match.phone_number}`);
    console.log(`       sources: ${r.phone_sources.join(", ")}`);
    console.log(`    🌐 ${r.match.open_website || "—"}`);
    console.log(`    ⭐ ${r.match.rating}/5 (${r.match.reviews_count} reviews)`);
    console.log(`    Tags: segment=${(r.match as any)._motel4_segment} score=${(r.match as any)._motel4_score}/100 tier=${(r.match as any)._motel4_country_tier}`);
    console.log(`    Confidence: ${r.confidence}`);
    console.log(`    💡 ${r.why_motel4_lead}`);
  } else {
    console.log(`  ✗ No match: ${r.reason || "unknown"}`);
  }
  console.log(`  (${dt}s)`);
}
console.log("\n" + "=".repeat(60));
console.log("Demo complete.");
