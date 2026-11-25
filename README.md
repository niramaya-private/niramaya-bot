# niramaya-bot

Telegram bot for patients, a thin client of niramaya-api. Decision support only, synthetic data only.

Press **Sign in** (or /start the first time), send your email or phone, then the code. After that a button keyboard stays on screen: Today (tick doses), Care plan, Medicines, Prescriptions (PDF files), Appointments (book and cancel), Allergies, Ask a question, Language (8 languages), Sign out. There are no commands to remember. Type or speak any question about the record, in any language (the language is detected), for a cited answer. Dose reminders arrive on their own.

## Run
```
pnpm install
BOT_TOKEN=<from @BotFather> API_BASE_URL=http://localhost:8000 pnpm dev
```
Without a Telegram account, use the local stand-in and play the patient with curl:
```
pnpm mock                                         # fake Telegram on :8081
BOT_TOKEN=test TELEGRAM_API_ROOT=http://localhost:8081 REMINDER_SECONDS=5 pnpm dev
curl -s localhost:8081/_say    -d '{"chat":1,"text":"/start"}'
curl -s localhost:8081/_press  -d '{"chat":1,"data":"dose:take:0"}'
curl -s localhost:8081/_voice  -d '{"chat":1,"text":"What medicines am I taking?"}'
curl -s localhost:8081/_outbox                    # what the bot sent
```
Voice notes from real Telegram are Opus and need `ffmpeg` on the machine running the bot (the Docker image has it).

## Notes
Sessions are one JSON file (`DATA_DIR/sessions.json`, mode 600), so run one instance. The sign-in code message is deleted from the chat after use. Long polling only, no webhook yet.
