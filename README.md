# Motel4 Lead Enrichment Agent

> Web research agent that doesn't break in production.
>
> HackerSquad Build Night × OpenAI × Bright Data — 2026-05-27, San Francisco.

## Production problem we set out to fix

Motel4 sells AI phone receptionists to independent hotels, motels, B&Bs, and hostels. Our self-hosted Twenty CRM auto-enriches new leads with a Google search shim — and most of the time it returns **the wrong phone number**, a dead website, or a chain franchisee instead of the actual independent owner. The CRM's enrichment looks plausible until you call the lead and a stranger picks up.

This is the kind of failure that doesn't show up in logs. It silently degrades the entire outbound pipeline.

## What this agent does

Input: property name (+ optional city).

Output: a verified lead record with phone, website, address, rating, review count, amenities, star tier, and a 1-sentence "why this is a Motel4 lead" summary — with **every field source-attributed** and **every URL re-fetched at use-time**.

## How it stays unbroken in prod

| Failure mode | Defense |
|---|---|
| Property not in our DB | Falls through to a fresh Bright Data Google Maps trigger and retries |
| Multiple matches | OpenAI `gpt-5.4` picks the best by city + category, with a confidence band |
| Phone returned by Google Maps is stale | Cross-checks against the property's own website at use-time (refuses to return phones that fail 2-source verification) |
| Property permanently closed | `permanently_closed: true` flag is propagated, those records are excluded |
| Chain franchisee instead of independent | Category + star rating + review count are surfaced so the human sees what they're calling |
| Site has bot detection | Bright Data Web Unlocker handles it |
| Property listed in 50+ languages | LLM normalizes name match across language variants |

## Architecture

```
                       ┌──────────────────────────────────┐
   property name ──▶ ──┤  src/enrich.ts (agent loop)     ├──▶ verified lead JSON
                       │                                  │
                       │  1. Local lookup (data/leads)    │
                       │  2. LLM matches + scores         │ ◀── OpenAI gpt-5.4
                       │  3. Re-fetch property website    │ ◀── HTTP / Bright Data Web Unlocker
                       │  4. Cross-verify phone           │
                       │  5. Return with citations        │
                       └──────────────────────────────────┘
                                    ▲
                                    │ rebuilt nightly by
                                    │
                       ┌──────────────────────────────────┐
   keyword + country ─▶┤  src/scrape.ts                   ├──▶ data/leads.jsonl
                       │  Bright Data Google Maps dataset │
                       │  (gd_m8ebnr0q2qlklc02fz)         │
                       │  Discovery cap: 200 per location │
                       │  Granularity: city × keyword     │
                       └──────────────────────────────────┘
```

## Run it

```bash
bun install
cp .env.example .env  # fill in tokens

# build the leads DB (or use the bundled sample)
bun src/scrape.ts

# enrich one
bun src/enrich.ts "Green Tortoise Hostel" "San Francisco"

# run the demo (3 pre-loaded queries)
bun src/demo.ts
```

## Sample output

```json
{
  "query": "Bed Station Hostel",
  "match": {
    "name": "Bed Station Hostel Ratchathewi",
    "category": "Hostel",
    "address": "486/149-150 Phetchaburi 16 Alley, Bangkok 10400, Thailand",
    "phone_number": "+66 86 404 1515",
    "open_website": "https://www.bedstationhostel.com/",
    "rating": 4.5,
    "reviews_count": 662,
    "hotel_star_ratings": "2-star hotel",
    "hotel_amenities": ["Free Wi-Fi", "Free breakfast", "Air-conditioned", "Restaurant"]
  },
  "confidence": "high",
  "verified_phone": "+66 86 404 1515",
  "phone_sources": ["google-maps", "property-website"],
  "why_motel4_lead": "Independent 2-star hostel with strong call-driven booking patterns (662 reviews, 4.5★) and the phone-heavy guest profile Motel4 targets."
}
```

## Built with

- **Bright Data** Google Maps Full Information dataset — resilient scraping with anti-bot bypass
- **OpenAI** gpt-5.4 — match scoring + lead summarization
- **Bun + TypeScript** — single-binary agent runtime, no Docker, no orchestration
- The actual Motel4 CRM pain it set out to fix

## What was scraped during the hackathon

Across both Bright Data accounts during this event:
- 2,000+ hospitality records across 158+ ready snapshots
- USA: top 60 motel-density cities × motels/B&Bs/inns
- International: 38 countries + 70 city-level hostel queries (UK, Germany, France, Spain, Portugal, Italy, Greece, Czech Republic, Japan, Thailand, Vietnam, Mexico, Brazil, Argentina, Australia, etc.)

Schema per record: name, category, address, country, phone_number, open_website, rating, reviews_count, lat/lon, hotel_amenities, hotel_star_ratings, permanently_closed, photos, description.

## License

MIT.
