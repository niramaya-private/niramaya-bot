# niramaya-bot

Telegram bot for patients of Niramaya. It lets a patient see today's medicines, get dose reminders, manage appointments and ask questions about their own record, in eight Indian languages and by text or voice.

It is a thin client of [niramaya-api](https://github.com/niramaya-private/niramaya-api). The API decides everything: what is due, what an answer is, what counts as an emergency. The bot only lays the result out in the patient's language. It keeps no files and no tokens: the link between a chat and a patient, the settings and every "already sent" marker live in the API database, so the container can be replaced at any time.

## How it fits with the other repos

All repos live under [github.com/niramaya-private](https://github.com/niramaya-private).

| Repo | Role |
|---|---|
| niramaya-api | Backend and system of record (FastAPI, Postgres with pgvector, Neo4j). The bot talks only to this. |
| niramaya-web | Doctor dashboard (Next.js) |
| niramaya-admin | Admin and management console (Next.js) |
| niramaya-ios | Patient app (SwiftUI). Shows the link code that connects a chat to an account. |
| niramaya-firmware | Desk device and simulator (ESP32-S3, PlatformIO) |
| niramaya-infra | AWS with Terraform, one EC2 host, docker compose |
| niramaya-bot | This repo, the Telegram patient bot |

```
Telegram --(webhook or long polling)--> bot --(X-Bot-Key)--> /api/bot/*             link, session, outbox, snooze, settings, triage
                                             --(patient token, 15 s cache)--> /api/patients/me/*   every read: consent check and audit row
```

## Features

- **Linking**, once per chat. Send the 8 digit link code from the Niramaya app (valid 10 minutes, one use), or send an email address or phone number and then the 6 digit sign in code. `/unlink` or the app ends it. A link expires 90 days after last use. One chat per patient.
- **Today** (`/today`): the day's doses with Taken and Skip. **Reminders** arrive on their own with Taken, Skip and Snooze 10 min (at most 3 snoozes per dose).
- **Medicines, care plan, prescriptions** (PDF), **appointments** (book and cancel), **allergies**, **lab results**, **last visit** summary, **who saw my data**, **messages** from the clinic (new ones arrive in the chat) and safety questions from the doctor.
- **Honest states**: a machine read lab value is shown as Draft until the doctor confirms it. Unknown is never shown as normal.
- **Ask**: type or speak any question about the record. The answer carries numbered sources or is refused. Emergency wording gets the emergency message, also before linking, using the API's rules, with no record read.
- **Voice**: voice notes in, optional spoken answers out (needs `ffmpeg`, included in the Docker image).
- **Settings** (`/settings`, `/quiet 22:00 07:00`, `/quiet off`): reminders on or off, quiet hours (India time, default 22:00 to 07:00), spoken answers on or off.
- **Languages**: English, Hindi, Malayalam, Tamil, Telugu, Kannada, Bengali, Marathi. Hindi covers every string. The other six cover linking, reminders, unlinking, messages and buttons, and show English for the rest. Catalogues are machine translated and marked `_reviewed.*: false` until a native speaker checks them.
- **Private chats only.** Groups, supergroups and channels are ignored so a record is never shown to other people.

### Reminders without duplicates

Every `REMINDER_SECONDS` the bot calls `POST /api/bot/outbox/claim`. The API works out what is due from the database (doses from 1 minute before to 45 minutes after the slot that are not yet taken or skipped, new clinic messages, open safety questions) and claims each item once. The bot sends it and acknowledges. An item claimed but never acknowledged is retried after 2 minutes, at most 3 times. A restart or a second replica never sends twice. Quiet hours hold reminders until they end. If Telegram reports the bot as blocked, the link is revoked and nothing more is sent. Buttons carry what they need in their callback data, so they keep working after a restart.

## Stack

TypeScript on Node 20 or newer, [grammY](https://grammy.dev), pnpm, `tsx` for development, Docker (multi-arch, linux/arm64 and linux/amd64). No database of its own.

## Setup and run

You need Node 20+, pnpm, and a running niramaya-api (`docker compose up` in that repo). Run this repo's commands from its root.

### Configuration

Environment variables only. The names equal the SSM Parameter Store names used on AWS. Locally copy `.env.example` to `.env` (gitignored). Never commit values.

| Name | Meaning |
|---|---|
| `TELEGRAM_BOT_TOKEN` | From BotFather. Any text works with the simulator. |
| `BOT_API_KEY` | Shared secret with the API (same name there). Without it the API answers `BOT_DISABLED`. |
| `API_BASE_URL` | The API, for example `http://localhost:8000`. |
| `TELEGRAM_WEBHOOK_URL` | Public https URL of the webhook. Set means webhook mode, empty means long polling. |
| `TELEGRAM_WEBHOOK_SECRET` | Webhook mode: 16 to 256 characters of `A-Za-z0-9_-`. Telegram echoes it in `X-Telegram-Bot-Api-Secret-Token`. |
| `TELEGRAM_API_ROOT` | The local simulator instead of api.telegram.org. |
| `BOT_MODE`, `PORT`, `REMINDER_SECONDS`, `RATE_LIMIT_PER_MIN`, `LOG_LEVEL` | Optional, defaults in `.env.example`. |

The API additionally reads `BOT_API_KEY`, `TELEGRAM_BOT_USERNAME` (for the `t.me` deep link shown with a link code) and `TELEGRAM_LINK_DAYS`.

### Run locally with no Telegram account

```
pnpm install
cp .env.example .env              # set BOT_API_KEY (same as the API) and API_BASE_URL

pnpm sim                          # terminal 1: a fake Telegram on :8081
TELEGRAM_BOT_TOKEN=sim TELEGRAM_API_ROOT=http://localhost:8081 REMINDER_SECONDS=5 pnpm dev    # terminal 2

pnpm sim say 1 "/start"           # terminal 3: you are the patient in chat 1
pnpm sim say 1 12345678           # a link code from POST /api/me/telegram/link-code
pnpm sim press 1 "Taken"          # press an inline button by label or callback data
pnpm sim voice 1 "what medicines do I take"
pnpm sim outbox 1                 # everything the bot sent, with buttons
pnpm sim block 1                  # Telegram now refuses this chat
```

### Scripts

| Command | Does |
|---|---|
| `pnpm dev` | Run from source with `tsx`. |
| `pnpm build` / `pnpm start` | Compile to `dist/` and run it. |
| `pnpm sim` | The Telegram simulator and its client commands. |
| `pnpm setup-bot` | Set the bot's commands, description and about text through the Bot API. Needs `TELEGRAM_BOT_TOKEN`. |

### Real Telegram

1. Create the bot with `@BotFather` (`/newbot`) and put the token in `.env` as `TELEGRAM_BOT_TOKEN`.
2. Choose random values for `BOT_API_KEY` (also set in the API) and `TELEGRAM_WEBHOOK_SECRET`.
3. Run `pnpm setup-bot` to register commands and descriptions.
4. For webhook mode set `TELEGRAM_WEBHOOK_URL` to a public https address. The bot registers the webhook with the secret token at start. Without it the bot long polls.

### Production

- Image: `docker buildx build --platform linux/arm64,linux/amd64 -t niramaya-bot .` Non-root user, healthcheck, no volume, stops cleanly on SIGTERM.
- One HTTP server on `PORT` (default 8080): `POST /bot/webhook` (wrong or missing secret gives 401), `GET /bot/healthz` (503 when the reminder loop has stalled), `GET /bot/metrics` (Prometheus text). Only the webhook needs to be public.
- Behind the reverse proxy, route `/bot/*` to the bot container next to `/api/*` for the API.
- Logs are one JSON line per event with no message text, names, codes or tokens, and a short hash instead of the chat id.
- Rate limit: 30 updates per chat per minute. The API locks a chat after 5 wrong link attempts in 15 minutes (`LINK_LOCKED`).

## Project structure

```
src/
  index.ts      entry: starts the bot, server and reminder loop
  config.ts     environment variables and validation
  bot.ts        private-chat gate, rate limit, linking, language, settings, plain text
  features.ts   today, medicines, plan, prescriptions, appointments, labs, messages, safety questions
  ask.ts        cited questions and voice notes
  outbox.ts     reminder loop: claim, send, acknowledge
  api.ts        API client: bot key calls and patient-token calls with a short cache
  server.ts     webhook, /healthz, /metrics
  kit.ts, state.ts, log.ts, i18n.ts    keyboards and helpers, in-memory state, JSON logs, translations
  i18n/         en, hi, ml, ta, te, kn, bn, mr catalogues
tools/
  sim_telegram.ts   fake Telegram for local runs
  setup_bot.ts      registers commands and descriptions
Dockerfile          multi-arch image with ffmpeg
```

## Team

Capstone project, Thapar Institute of Engineering and Technology, Patiala (CPG 2026-28).

Om Rajpal, Jasvin Taneja, Dhruv Gupta, Mudrika Kumawat, Jasleen Kaur. Mentor: Dr. Payal Mittal.

---

Niramaya is decision support only and uses synthetic data only. It is not a medical device.
