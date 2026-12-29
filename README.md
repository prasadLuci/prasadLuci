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
- **Safety-First Execution & Risk Gate** (`lib/riskEngine.js`, `lib/paperBroker.js`)
  - **Paper Simulation Mode ON by default** ($25,000 ledger with realistic margin & 0.05% taker fees).
  - Live execution requires an explicit **Arm Live Mode** confirmation modal + verified API key for the target environment.
  - Deterministic pre-trade risk gate enforces max order notional, max open positions, max leverage cap, daily loss circuit breaker, cooldowns, and an **Emergency Kill Switch (`HALT ALL`)**.

## Delta Exchange API Setup Notes

1. Create an API key in Delta Exchange API Management with **Read Data** and **Trading** permissions only (never enable withdrawals).
2. **Demo / Testnet first**: use [demo.delta.exchange](https://demo.delta.exchange/app/account/manageapikeys) with the `India Demo (Testnet)` environment selector before connecting production capital.
3. **IP Whitelisting (Delta India)**: Delta India requires whitelisting India-located IPv4/IPv6 addresses for API keys (unless using an institutional account). Note that serverless cloud deployments may use non-Indian or rotating egress IPs; run locally or through a static whitelisted IP when trading Delta India production keys.

## Deployment & Concurrency Notes

- **Single-replica invariant (`--max=1`):** Order locks (`withUserOrderLock`), key-vault locks/epochs, bot cooldowns, rate-limit buckets, backoff timers, and the 15s strategy runner guard are process-local in memory. Keep Cloud Run configured with `--max=1` unless you migrate these primitives to shared distributed storage/leases.
- **Firestore Retention / TTL:** `riskEvents` and paper `trades` include a 90-day `expireAt` timestamp ready for a Firestore TTL policy (live `trades` omit `expireAt` to preserve audit history).

## Local Development

```bash
npm install
npm run build
npm start
```

Open `http://localhost:8080`.
See `.env.example` for optional environment variables.
