# City Lens (proof of concept)

Brisbane Lens for any city. Type a city; a Cloudflare Worker asks Claude (with web search) for a city pack,
which streams back as one JSON line per place so pins drop onto the map live. Each place is checked against
OpenStreetMap (Nominatim) and moved to its mapped position when found. Finished packs are saved to the shared
Firebase database, so the next person opening that city gets it instantly with no API call.

- `city.js` — city picker, streaming discovery, map verification, sanitising, caching, then boots the Lens
- `app.js` — the Lens (AR view, guide, quests, crew board, hunt, photos), driven by the pack
- `worker/worker.js` — the Cloudflare Worker that holds the Claude API key (secret `ANTHROPIC_API_KEY`)
- `config.js` — database URL and Worker URL
- `database.rules.json` — Firebase rules (adds `cities` and `idx` to the Brisbane Lens rules)

Live: https://wcdmanz-netizen.github.io/city-lens/
