# DeltaForge — Crypto Algo Trading Platform for Delta Exchange

Full-stack automated crypto perpetuals trading terminal, strategy builder, backtester, and encrypted API key execution engine built for **Delta Exchange** (`India Production`, `India Demo / Testnet`, and `Global Production`).

## Key Features

- **Multi-Environment Delta Exchange REST v2 Integration** (`lib/deltaClient.js`)
  - India Production: `https://api.india.delta.exchange`
  - India Demo (Testnet): `https://cdn-ind.testnet.deltaex.org`
  - Global Production: `https://api.delta.exchange`
  - Exact HMAC-SHA256 signing (`METHOD + timestamp + path + queryString + body`) with strict 5-second replay-window timestamp generation and required `User-Agent` headers.
  - Classified error diagnostics for IP whitelist rejections (including outgoing IP readout), clock skew (`SignatureExpired`), environment mismatches, and rate limits.
- **Server-Side Encrypted API Key Vault** (`lib/cryptoVault.js`)
  - API keys and secrets are **never** returned to the browser, logged, or stored plaintext.
  - Encrypted with **AES-256-GCM** (`v:2` envelopes bound with AAD `ownerId:env:field` and configurable `kid`):
    - Set `VAULT_ENCRYPTION_KEY` (32+ chars; optional `VAULT_ENCRYPTION_KEY_ID` and `VAULT_KDF_SALT`) to persist encrypted ciphertext across server restarts.
    - Otherwise keys are encrypted with an ephemeral CSPRNG key in server RAM for the active session.
  - Optional single-operator environment keys (`DELTA_API_KEY`, `DELTA_API_SECRET`, `DELTA_ENV`) are strictly gated behind `DELTA_OPERATOR_UID` or verified `DELTA_OPERATOR_EMAIL`. Disconnecting an environment key in the UI disarms live trading for that environment without removing the server-side env key.
- **Unified Strategy & Indicator Engine** (`lib/indicators.js`, `lib/strategies.js`)
  - 6 built-in quantitative strategies shared identically between backtesting and live execution:
    1. EMA Crossover Momentum (with Wilder RSI filter)
    2. SuperTrend + EMA Bias
    3. RSI Mean Reversion
    4. Bollinger Squeeze Breakout
    5. MACD Signal Divergence
    6. Adaptive Range Grid
- **Event-Driven Backtester** (`lib/backtester.js`)
  - Taker fees, slippage, leverage, intrabar stop-loss / take-profit simulation.
  - Computes Net PnL, Return vs Buy & Hold, Win Rate, Profit Factor, Max Drawdown, Sharpe Ratio, and Sortino Ratio.
  - Interactive HiDPI Canvas candlestick chart (with overlays & entry/exit markers) and underwater drawdown equity curve.
- **Pine Script v5 Studio & Custom Code Lab** (`lib/pineScript.js`, `lib/customStrategyRunner.js`)
  - Transpiles Pine Script v5 strategies (`//@version=5`, `input.*`, `var`/`varip`, lookbacks `[n]`, `ta.*`, `math.*`, `strategy.entry/close/exit`, `alertcondition`) with `NaN`-based `na` warmup semantics inside a sandboxed QuickJS WASM Worker.
  - Includes 6 Pine v5 starter templates (`EMA Cross + RSI Filter`, `SuperTrend Trend Rider`, `Bollinger Mean Reversion`, `MACD Momentum Cross`, `Donchian Turtle Breakout`, `Blank Pine v5 Starter`), live `input.*` inspection, and direct handoff to Paper Bots, Delta Webhook Bots, and TradingView alert snippets.
- **Two-Way Webhook Engine** (`lib/deltaWebhookBridge.js`, `lib/webhooks.js`, `src/components/WebhooksView.jsx`)
  - **Outbound — From Delta Exchange (Trading Bot):** Connect webhook URLs created under Delta Exchange `AlgoHub → Trading Bot → Create Webhook` (strict HTTPS allowlist for official `*.delta.exchange` / `*.deltaex.org` hosts). Renders TradingView-style alert JSON (`strategy_id`, `symbol`, lowercase `buy`/`sell`, whole-lot integer `qty`) with redacted audit logs—**no API key or IP whitelist required**.
  - **Inbound — To DeltaForge (TradingView Alerts):** Authenticated webhook endpoints (`X-Webhook-Secret` header or JSON body secret, SHA-256 + timing-safe comparison, replay deduplication, ticker normalization) with live execution logs.
- **Safety-First Execution & Risk Gate** (`lib/riskEngine.js`, `lib/paperBroker.js`)
  - **Paper Simulation Mode ON by default** ($25,000 ledger with realistic margin & 0.05% taker fees).
  - Live execution requires an explicit **Arm Live Mode** confirmation modal + verified API key for the target environment.
  - Deterministic pre-trade risk gate enforces max order notional, max open positions, max leverage cap, daily loss circuit breaker, cooldowns, and an **Emergency Kill Switch (`HALT ALL`)**.

## Delta Exchange API Setup Notes

1. Create an API key in Delta Exchange API Management with **Read Data** and **Trading** permissions only (never enable withdrawals).
2. **Demo / Testnet first**: use [demo.delta.exchange](https://demo.delta.exchange/app/account/manageapikeys) with the `India Demo (Testnet)` environment selector before connecting production capital.
3. **IP Whitelisting (Delta India)**: Delta India requires whitelisting India-located IPv4/IPv6 addresses for API keys (unless using an institutional account). Serverless cloud deployments may use non-Indian or rotating egress IPs; either **run DeltaForge locally on your machine in India** (below) or use **Delta Trading Bot Webhook mode** (no API key or IP whitelist required).

## Deployment & Concurrency Notes

- **Single-replica invariant (`--max=1`):** Order locks (`withUserOrderLock`), key-vault locks/epochs, bot cooldowns, rate-limit buckets, backoff timers, and the 15s strategy runner guard are process-local in memory. Keep Cloud Run configured with `--max=1` unless you migrate these primitives to shared distributed storage/leases.
- **Firestore Retention / TTL:** `riskEvents` and paper `trades` include a 90-day `expireAt` timestamp ready for a Firestore TTL policy (live `trades` omit `expireAt` to preserve audit history).

## Run Locally in India (Whitelist Your Indian IP)

Running DeltaForge on your own computer in India sends Delta Exchange REST API requests directly from your Indian broadband/mobile IPv4 address.

### Prerequisites

- **Node.js 22+** and **Git**
- **Google Cloud CLI (`gcloud`)** for local server access to Firestore (`deltaforge-db` in project `singular-amulet-33zd3`) via Application Default Credentials (or set `GOOGLE_APPLICATION_CREDENTIALS` to a service-account JSON key file with Firestore access)

### 1. Clone (or pull), authenticate, build, and start

```bash
git clone https://github.com/prasadLuci/prasadLuci.git
cd prasadLuci

# One-time local auth so the backend can read/write Firestore (deltaforge-db)
gcloud auth application-default login
# If Firestore asks for a quota project, run:
gcloud auth application-default set-quota-project singular-amulet-33zd3

npm install
npm run build
npm start
```

If you already cloned the repo earlier, run `git pull origin main` inside the folder before `npm install && npm run build && npm start`.

The local server binds to `127.0.0.1:8080` and prints `http://localhost:8080`. Open **`http://localhost:8080`** in your browser (`127.0.0.1` auto-redirects to `localhost` so Google Sign-In works smoothly).

### 2. Optional: persist encrypted API keys across restarts

By default, API keys entered in the UI are encrypted with an ephemeral in-memory key and cleared on restart. To persist encrypted keys across restarts, copy `.env.example` to `.env`, set `VAULT_ENCRYPTION_KEY` (32+ characters), and start with Node 22's built-in env loader (do not commit `.env`):

```bash
node --env-file=.env server.js
```

### 3. Find and whitelist your Indian IPv4 address

- **macOS / Linux / Git Bash:**
  ```bash
  curl https://api.ipify.org
  ```
- **Windows PowerShell:**
  ```powershell
  (Invoke-RestMethod https://api.ipify.org)
  ```

Copy the returned IPv4 address and add it to your API key whitelist in **Delta Exchange India → API Management** (test with **India Demo / Testnet** first). If Delta ever rejects a request due to a changed home/ISP IP, the **API Keys** screen in DeltaForge also displays the outgoing IP reported by Delta.

> **Tip:** To avoid IP whitelisting altogether when your ISP IP changes, use **Webhooks → From Delta Exchange (Trading Bot)** mode instead.

