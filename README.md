# Ottonews

Ottonews is a standalone, single-user German news reader. Every day it produces one fixed briefing on Berlin time, takes its raw material from RSS, and adjusts recommendations and reading difficulty separately based on your news ratings and word lookups. The interface is designed primarily for mobile browsers, and word lookups return Chinese definitions with the original sentence as context.

## Running locally

Requires Node.js 24 and npm. If a `.env` already exists, keep its settings. For a first install, create a local `.env` from `.env.example`.

```sh
npm ci
npm run build
npm start
```

Open [Ottonews locally](http://127.0.0.1:8787). The server writes its data to `data/ottonews.sqlite`. No model is needed if you only want to try the interface or diagnose RSS. To generate briefings and word lookups, set `OTTO_AI_PROVIDER`, `OTTO_AI_MODEL` and the matching `OPENAI_API_KEY` or `DEEPSEEK_API_KEY` on the server. The model must support JSON object output on `/chat/completions`. `OTTO_LOOKUP_MODEL` can specify a separate model for word lookups. The server can estimate costs from configured prices per million tokens; when no prices are set, it only records token usage.

In **Einstellungen** you can configure the collection interval, briefing time, recommendation shares, difficulty and sources. By default it collects every 60 minutes, starts generating at 07:45 and targets 12 articles. It starts at B1+, with an experimental unknown-word rate of 5%–8% and subjective difficulty calibration turned off. Once a briefing is published, new interest ratings only affect later briefings. When there are not enough candidates it publishes a shorter issue; when no reliable rewrite is available it keeps its state and retries.

```sh
npm run ops -- probe      # Test the feeds in the registry, output diagnostic statistics only
npm run ops -- collect    # Manually collect the enabled feeds
npm run ops -- briefing   # Try to generate today's official briefing (calls the configured model)
npm run ops -- sources    # Show collection quality and failure records
npm run ops -- status     # Show the latest status of background jobs
npm test
```

### Reading and exporting

- In **Heute**, rate headlines from 1 to 5. Tap a headline to open the full text, or simply skip it.
- Tap a German word to show its Chinese definition, the original sentence and irregular verb conjugations. On mobile, long-press and drag to select a phrase; in desktop browsers, drag to select text. Each successful lookup records one unknown-word mark, and the word can be saved to the vocabulary list as an Anki card. Repeating the action at the same position in the same article reuses the existing record.
- In **Wörter**, search and filter vocabulary, or export saved cards. Export as TSV; on iPhone and iPad, CSV with the system share sheet is preferred. Cards import as `Basic`, using the `Ottonews::Deutsch` deck and their own GUIDs.
- In **Archiv**, view headlines and article text as published. In **Statistik**, view recommendation hit rate, rating coverage, prediction error, daily unknown-word rate and model changes.

## Persistent deployment

Ottobook's GitHub Pages can host a static reader. Ottonews needs a long-running process for SQLite, server-side secrets and scheduled jobs. You can run it as a single container on an existing Linux host, NAS or private server, and reach it from your phone through an HTTPS reverse proxy on a private network.

1. On the deployment host, configure the model and a strong random `OTTO_PASSWORD` in `.env`. If the proxy rewrites `Host`, set `OTTO_ORIGIN` to the HTTPS address the phone actually uses.
2. Run `docker compose up -d --build`. Compose binds the port to the host's `127.0.0.1`, stores data in the `ottonews-data` volume, and restarts the process after the host reboots.
3. Enable an HTTPS reverse proxy on a host that is already on your private network. For example, a host with Tailscale configured can run `tailscale serve --bg 8787`; once the phone joins the same private network, open the HTTPS address the command returns. The app login username is `otto` and the password is `OTTO_PASSWORD`. [Tailscale docs on private Docker services](https://tailscale.com/docs/solutions/host-private-server-docker)
4. Check the first briefing with `docker compose logs -f ottonews` or the background job list in the interface. Back up the database with SQLite's online backup, or pause the container and back up the whole data volume. When restoring, use the same data volume and keep a single writing service.

Source licenses in the registry are configured for private use. The server only sends rewritten content and attribution to the browser. By default, this project's deployment configuration publishes the container port only on the loopback address. For notes on registry changes, publisher licenses and model usage costs, see [Implementation and acceptance notes](docs/implementation.md).

## Code structure

| Path | Responsibility |
| --- | --- |
| `config/feeds.json` | Official feed URLs, terms, source categories and enablement permissions |
| `server/feeds.ts`, `server/features.ts` | RSS collection, cleaning, deduplication, quality and content features |
| `server/interest.ts`, `server/language.ts` | Separate interest model and vocabulary model |
| `server/jobs.ts`, `server/ai.ts` | Scheduling, fixed briefings, rewriting, source verification and LLM cache |
| `server/migrations`, `server/reader.ts` | SQLite migrations, reading, ratings and vocabulary events |
| `src`, `shared` | Vite mobile reader plus shared types, word selection and definition components |
