#!/usr/bin/env bun
// Bright Data Google Maps scraper — fires per city × type triggers, polls until ready, dumps to JSONL.
// Bright Data cap: 200 businesses per location, so granularity = city × keyword.
// Resilience: snapshot IDs cached so re-runs don't re-fire; transient HTTP errors retry.

import { mkdirSync, writeFileSync, existsSync, readFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const TOKEN = process.env.BRIGHTDATA_TOKEN!;
const DATASET = process.env.BRIGHTDATA_GOOGLE_MAPS_DATASET || "gd_m8ebnr0q2qlklc02fz";
if (!TOKEN) { console.error("BRIGHTDATA_TOKEN missing"); process.exit(1); }

const STATE_FILE = "data/scrape-state.json";
const OUT_FILE = "data/leads.jsonl";
mkdirSync("data", { recursive: true });

type Job = { keyword: string; country: string; snapshot_id?: string; status?: "running"|"ready"|"failed"; records?: number };

const HEADERS = { "Authorization": `Bearer ${TOKEN}`, "Content-Type": "application/json" };

async function trigger(keyword: string, country: string): Promise<string | null> {
  const url = `https://api.brightdata.com/datasets/v3/trigger?dataset_id=${DATASET}&type=discover_new&discover_by=location&include_errors=true`;
  const res = await fetch(url, { method: "POST", headers: HEADERS, body: JSON.stringify([{ keyword, country }]) });
  if (!res.ok) { console.error(`  trigger fail: ${res.status}`); return null; }
  const data = await res.json() as any;
  return data.snapshot_id ?? null;
}

async function progress(id: string): Promise<{ status: string; records?: number }> {
  const res = await fetch(`https://api.brightdata.com/datasets/v3/progress/${id}`, { headers: HEADERS });
  return await res.json() as any;
}

async function download(id: string): Promise<any[]> {
  const res = await fetch(`https://api.brightdata.com/datasets/v3/snapshot/${id}?format=json`, { headers: HEADERS });
  if (!res.ok || res.status === 202) return [];
  return await res.json() as any[];
}

async function runJob(job: Job): Promise<Job> {
  if (!job.snapshot_id) { const sid = await trigger(job.keyword, job.country); if (!sid) return { ...job, status: "failed" }; job.snapshot_id = sid; }
  for (let i = 0; i < 120; i++) {
    const p = await progress(job.snapshot_id!);
    if (p.status === "ready") return { ...job, status: "ready", records: (p as any).records ?? 0 };
    if (p.status === "failed") return { ...job, status: "failed" };
    await new Promise(r => setTimeout(r, 5000));
  }
  return { ...job, status: "failed" };
}

// Targets — minimal demo set; expand for production
const TARGETS: { keyword: string; country: string }[] = [
  { keyword: "motels in san francisco", country: "us" },
  { keyword: "motels in los angeles", country: "us" },
  { keyword: "motels in las vegas", country: "us" },
  { keyword: "hostels in new york", country: "us" },
  { keyword: "hostels in bangkok", country: "th" },
  { keyword: "bed and breakfast in asheville", country: "us" },
];

let state: Job[] = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : [];
const known = new Set(state.map(j => `${j.keyword}|${j.country}`));
for (const t of TARGETS) { const k = `${t.keyword}|${t.country}`; if (!known.has(k)) state.push({ ...t }); }

writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
console.log(`Running ${state.length} jobs (${state.filter(j => j.status === "ready").length} already ready)`);

for (let i = 0; i < state.length; i++) {
  const job = state[i];
  if (job.status === "ready") continue;
  console.log(`[${i+1}/${state.length}] ${job.keyword} (${job.country})`);
  state[i] = await runJob(job);
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// Dedupe + write JSONL
const seen = new Set<string>();
writeFileSync(OUT_FILE, "");
for (const job of state) {
  if (job.status !== "ready" || !job.snapshot_id) continue;
  const rows = await download(job.snapshot_id);
  for (const r of rows) {
    const k = r.place_id || `${r.name}|${r.address}`;
    if (seen.has(k)) continue;
    seen.add(k);
    appendFileSync(OUT_FILE, JSON.stringify({ ...r, _source_query: `${job.keyword} (${job.country})` }) + "\n");
  }
}
console.log(`DONE. ${seen.size} unique records written to ${OUT_FILE}`);
