# 📚 FAIRMATCH – Unified Technical Documentation

This document consolidates the technical architecture, core business logic, and administrative manual for the Fairmatch project (Sports P2P Exchange).

---

# PART 1: General Technical Documentation

## 1. Project introduction
Fairmatch is a **P2P Sports Betting Exchange** (similar to Betfair). Unlike a traditional sportsbook, users place bets directly against each other.
- **Maker (Back):** User who posts a bet backing a given outcome.
- **Taker (Lay):** User who takes that bet by betting against that outcome.

The system manages order matching, escrow of funds, and automatic settlement based on actual sports results.

## 2. Technology stack

### Frontend
- **Framework:** React (Vite) + TypeScript.
- **UI Library:** Tailwind CSS + Shadcn/UI.
- **State Management:** React Context + custom Hooks.
- **Hosting:** Firebase Hosting.

### Backend (Serverless & Hybrid)
- **Runtime:** Node.js 20 (Google Cloud Functions Gen 2).
- **Database:** Google Cloud Firestore (NoSQL) - Source of Truth.
- **Engine V3:** Redis (Memorystore) for high-frequency trading, orderbook, and real-time matching.
- **Architecture:** Hybrid V2/V3.
    - **V2 (Legacy/Standard):** Direct Firestore writes.
    - **V3 (Next-Gen):** Redis-first writes + Async persistence to Firestore.
- **Authentication:** Firebase Auth.

### External integrations
- **Odds API / TheRundown:** Odds and sports results providers.
- **NowPayments:** Crypto payment gateway (USDT).

## 3. Folder architecture

### `/functions` (Backend)
Core of the system.
- `src/bets/`: Logic for bet creation (`createBet` for V2, `placeBetRedis` for V3).
- `src/cron/`: Scheduled tasks (market closing, odds sync, automatic resolution).
- `src/triggers/`: Reacts to DB changes (for example, updating counters when a bet is created).
- `src/admin/`: Endpoints exclusive to the admin panel.
- `src/workers/`: **V3 Infrastructure**.
    - `ledgerWorker`: Consumes Redis streams to persist bets/matches to Firestore.
    - `balanceSyncer`: Ensures eventual consistency between Redis balance and Firestore balance.

### `/src` (Frontend)
- `components/`: Reusable UI components.
- `pages/`: Main views (Admin, MyBets, MarketLiquidity).
- `lib/`: Client‑side business logic (Firebase services, odds calculations).

## 4. Data model (Firestore)

### Core collections
1.  **`users`**: Profiles, balances (`balance`, `frozenBalance`), role (`admin`, `user`).
2.  **`events`**: Sports fixtures. Stores metadata, status (`pre`, `live`, `completed`), and scores.
3.  **`bets`**: Bet orders.
    - Status: `open` (waiting), `matched` (100% filled), `partial` (partially filled).
4.  **`fills`**: **CRITICAL**. Represents the closed contract between two users.
    - Links `makerBetId` with `takerBetId`.
    - Defines agreed stake and potential winnings.
5.  **`ledger`**: Double‑entry ledger. Every money movement creates a record here for auditability.

## 5. Security and rules
- **Firestore Rules:** Strict. Users can only read/write their own data.
- **Backend validation:** All financial operations run in the backend (Cloud Functions) to prevent balance tampering.
- **Idempotency:** `idempotencyKeys` are used in critical transactions to avoid duplicate charges.

## 6. Dual ecosystem (Real vs Virtual)
The platform runs two parallel, fully isolated financial “worlds”:
1.  **Real Mode (USDT):** Real money. Uses the `balanceMicro` field in the database. Transactions generate on‑chain movements (via NowPayments).
2.  **Virtual Mode (vUSDT):** Play money for testing and fun. Uses `virtualBalanceMicro`.
    *   **Auto-Refill Gift:** If a user's virtual balance drops below **5 vUSDT**, the system automatically grants a gift of **1000 vUSDT** to allow them to continue testing the platform.

*Note:* The backend strictly enforces that a virtual bet can only be matched by another user with virtual funds. Real and virtual never mix.

## 7. Low‑level technical specifications (Hardcore Specs)

### 🔴 Redis V3 Engine (The "Ferrari" Layer)
Used for the real‑time orderbook, concurrency control, and high-speed matching.
*   **Key structure:** `orderbook:{eventId}:{marketType}` (ZSET of bet IDs sorted by odds).
*   **Matching engine (Lua scripts):** Matching logic runs directly inside Redis via Lua scripts (`MATCH_BET_LUA_V3`). This guarantees **strict atomicity** and microsecond‑level speed.
*   **Asynchronous persistence (Streams):**
    1.  **Input:** User calls `placeBetRedis` (HTTP).
    2.  **Process:** Lua script executes match/place logic in RAM.
    3.  **Output:** Result is written to Redis Stream `matches:global`.
    4.  **Persistence:** `ledgerWorker` consumes the stream and writes to Firestore (`bets`, `fills`, `ledger`) asynchronously.
*   **Shadow Mode:** V2 traffic (`createBet`) asynchronously triggers V3 logic to test load without affecting the user experience.

### 🔢 Precision engineering (Micros)
To avoid floating‑point errors (for example, `0.1 + 0.2 = 0.300000004`), all monetary amounts are stored as **integers (micros)**.
*   **Factor:** 1,000,000 (1 million).
*   **Example:** 10.50 USDT is stored as `10500000`.
*   **Conversion:** Values are only divided by 1M at render time on the frontend.

### ⚡ Sharded counters (Distributed counters)
Firestore has a limit of ~1 write/second per document. For global counters (for example “Total Staked”), the system uses **sharding**.
*   **Write:** `shard_id = random(0, num_shards)`. Increment `_counter_shards_/{shard_id}`.
*   **Read:** Sum all shards to obtain the global total.

### 📒 Ledger (Double‑entry accounting)
Each financial movement generates an immutable record in the `ledger` collection.
*   **Schema:** `{ debit: userId, credit: 'SYSTEM', amount: 1000, type: 'BET_PLACEMENT', refId: 'bet_123' }`.
*   **Integrity:** The sum of all debits and credits in the system must always be 0.
*   **Mass conservation principle (Zero Sum):** Code is designed under the physical principle that money is neither created nor destroyed, only transferred. `Total Won = Total Lost`. Any deviation triggers a critical alert in the `consistencySweeper`.

### 🔒 Webhooks and security (NowPayments)
*   **Validation:** Each payment notification is verified with HMAC‑SHA512 signature (`x-nowpayments-sig`) using the secret key `IPN_SECRET`.
*   **Anti‑replay:** The system checks that each `payment_id` has not been processed before.

## 8. Scalability and high‑performance architecture
The system is designed to scale to thousands of concurrent users through:
- **Serverless architecture (Cloud Functions Gen 2):** Automatically scales with demand.
- **Redis (Hot Data):** Manages real‑time betting logic, removing Firestore’s 1 write/sec bottleneck.
- **Sharding (Distributed counters):** Spreads load across multiple counter shards to avoid contention.
- **Integer math (Micros):** Precise funds management without floating‑point errors.

## 9. Market rules (Pre‑Match & T‑2)
Fairmatch operates under a strict **pre‑match betting** model. There is no live betting in order to ensure fairness and simplify settlement.

### 🛑 T‑2 rule (Market close)
To avoid unfair advantages (for example, betting after kickoff or with last‑minute insider info), the system enforces a hard close:
*   **Rule:** All markets are automatically closed **2 minutes before** the official start time (`startTime`).
*   **Effect:**
    1.  New bets cannot be created (`createBet` rejects the request).
    2.  Existing bets cannot be accepted (`acceptBet` rejects the request).
    3.  `open` bets that were not matched are automatically cancelled and funds are returned to the Maker.

### ⚙️ Technical implementation
1.  **Real‑time validation:**
    *   In `createBet` and `acceptBet`, the system checks: `if (now > event.startTime - 2 minutes) throw Error("Market Closed")`.
2.  **Cleanup cron (`marketCloser`):**
    *   **Frequency:** Every 1 minute.
    *   **Logic:** Finds events whose `startTime` is less than 2 minutes away.
    *   **Action:** Marks the event as `marketClosed: true` and runs `cancelOpenBetsForEvent` to refund unmatched open bets.

## 10. DevOps and automation scripts
The project includes a PowerShell script suite (`/scripts`) to streamline deployment and maintenance:

| Script | Description |
| :--- | :--- |
| `0-bootstrap.ps1` | Bootstraps a new environment in GCP/Firebase from scratch (APIs, Auth, DB). |
| `1-deploy.ps1` | Deploys security rules, indexes, and Cloud Functions in the correct order. |
| `2-seed.js` | Seeds the database with test users and simulated events. |
| `3-rollout.md` | Step‑by‑step guide for gradual production rollout. |

---

# PART 2: Core Logic and Lifecycles

This section describes the internal behavior of the betting engine (“The Matching Engine”) and its automated cycles.

## 1. Bet lifecycle (Hybrid Architecture)

The system currently operates in a **Hybrid Mode**, supporting both Legacy (V2) and Next-Gen (V3) flows simultaneously.

### Flow A: V3 Engine (Admin / High-Performance)
**Function:** `placeBetRedis` (HTTP Endpoint)
1.  **Request:** Client sends bet payload to `placeBetRedis`.
2.  **Redis Execution:**
    - Checks balance in Redis (`user:{uid}:balance`).
    - Runs Lua Script (`MATCH_BET_LUA_V3`).
    - Updates Orderbook ZSETs.
    - Emits event to `matches:global` stream.
3.  **Response:** Returns `200 OK` with `betId` immediately (sub-millisecond latency).
4.  **Async Persistence:**
    - `ledgerWorker` picks up the event.
    - Creates Firestore documents (`bets/{id}`, `fills/{id}`).
    - Updates Firestore Ledger.

### Flow B: V2 Engine (Standard Users)
**Function:** `createBet` (Callable)
1.  **Validation:** Checks Firestore balance.
2.  **Persistence:** Writes directly to Firestore (`bets/{id}`).
3.  **Shadow Mode (Testing):**
    - Triggers a "fire-and-forget" call to `placeBetRedis` (V3).
    - This allows testing V3 load and logic with real production traffic, without affecting the V2 user's result.

### Phase 2: Matching (Taker)
**Function:** `acceptBet` (V2) or `placeBetRedis` (V3)
- **V3:** Matching happens automatically inside the Lua script if a crossing order exists.
- **V2:** Taker selects a specific bet. System verifies availability and creates a `fill`.

### Phase 3: Resolution (Oracle)
**Crons:** `updateLiveScores` and `syncEvents`
1.  The system queries external APIs (TheRundown/OddsAPI) every X minutes.
2.  When an event is finished, it updates status to `completed` and stores the winner (for example, "home", "away", "draw").

### Phase 4: Settlement
**Worker:** `settlementWorkerV3` (in `functions/src/workers/`)
1.  Detects completed events.
2.  Fetches all `fills` associated with that event.
3.  **Winner logic:**
    - If the Maker wins: Receives stake plus profit (from the Taker).
    - If the Taker wins: Receives stake plus profit (from the Maker).
4.  **Commission (9%):** A **9%** fee is charged on **net profit only**.
    *   No commission is charged on stake, only on profit.
    *   *Example:* If net profit is 100, the user receives 91 and the platform retains 9.
    *   *Destination:* Fee funds are moved to a treasury account (`TREASURY_USER_ID`) and logged in the Ledger as `FEE_COLLECTION`.
5.  **Ledger:** Writes payout and fee transactions.
6.  **Unfreezing:** Releases locked funds.

## 2. Critical functions and cron jobs

### 🕒 Cron jobs (Automation)
Location: `functions/src/cron/`

| Name | Frequency | Function |
| :--- | :--- | :--- |
| `marketCloser` | Every 1 min | Closes bets on events that have already started (prevents late betting). |
| `syncEvents` | Every 15–60 min | Imports new events and updates reference odds. |
| `updateLiveScores` | Every 1–5 min | Updates live scores and detects finished matches. |
| `consistencySweeper` | Daily | “Garbage collector” that looks for mathematical inconsistencies in balances. |
| `stuckEventSettler` | Every hour | Attempts to resolve events stuck in settlement state. |

### 🛡️ Integrity system (Audit)
Location: `functions/src/admin/auditTool.ts`
The system includes an internal auditor that can be invoked manually or via cron.
- **Balance verification:** `Wallet Balance` vs `Ledger sum`. They must match exactly.
- **Bet verification:** `Total Staked` vs `Total in Fills` + `Total Open`.

## 3. Partial fills logic
The system allows a large bet (for example 1000) to be covered by multiple smaller users (for example 10 users staking 100 each).

**“Bet Splitting” algorithm:**
When a Taker covers only part of the Maker’s bet (for example, Maker offers 1000, Taker takes 100):
1.  **Reduction:** The original (“Parent”) bet reduces its `remainingStake` (from 1000 to 900) and remains `open` in the market.
2.  **Cloning (Child bet):** A new bet (“Child”) is created for the exact matched amount (100).
    *   This new bet is created immediately with status `matched`.
    *   It contains traceability metadata: `isSplit: true`, `parentId: {originalBetId}`.
3.  **Fill:** The `fill` contract points to the Child bet.
4.  **Result:** The market still shows the original bet (now smaller), and the history shows the closed bet.
5.  **Market visualization:** The frontend queries `bets` filtering by `status: 'open'`. Thanks to splitting, it always shows the actual remaining available stake.

## 4. Error handling and “Hospital”
If settlement fails (for example, network error mid‑process), the bet is moved to a special collection or “error” state.
- **Admin Hospital:** Tool in the admin panel to inspect “sick” bets and either retry settlement or manually cancel them and refund funds.

## 5. Advanced verification and payments

### 🧠 Result verification (Oracle System)
The automatic settlement system (`UltimateResultVerifier`) relies **exclusively** on official sports data sources to guarantee maximum accuracy and avoid interpretation errors.

#### Integration details (Odds API)
The system consumes the `the-odds-api.com` API via two scheduled processes:

1.  **Event synchronization (`syncEventsFromOddsApi`)**
    *   **Frequency:** Every **6 hours**.
    *   **Purpose:** Discover new fixtures and update initial odds.
    *   **Endpoints:**
        *   `GET /v4/sports`: Fetch list of active sports.
        *   `GET /v4/sports/{sport_key}/odds`: Fetch events and odds (`regions=eu,us`, `markets=h2h`).

2.  **Score updates (`updateLiveScores`)**
    *   **Frequency:** Every **6 minutes**.
    *   **Purpose:** Detect event completion and retrieve final score.
    *   **Logic:** Queries events flagged as `live` or that should have started less than 24 hours ago.
    *   **Endpoint:**
        *   `GET /v4/sports/{sport_key}/scores`: Fetch scores and completion status (`daysFrom=3`).

#### Source hierarchy
1.  **Primary source (Odds API):** The only authorized source for automatic settlement. If Odds API marks an event as `completed` and provides final scores, the system processes payouts immediately.
2.  **Fallback (TheRundown):** Used only when Odds API fails to update an event for more than 4 hours after expected completion.
3.  **No AI intervention:** AI modules (`AIConsistencyChecker`) and web search (`GoogleResultChecker`) are **fully disabled** in production settlement flows. Settlement is 100% deterministic and based on sports APIs.
    *   *Roadmap:* Future integration planned only as an **admin assistance tool**, providing AI‑generated context summaries before a manual `Set Result`, without any automatic write permissions.

### 🛡️ Balance Guardian (Consistency Guard)
A security trigger (`balanceGuardian`) monitors Firestore 24/7.
- **Function:** If a balance is modified manually in the database (for example, by an admin in Firebase console), it **immediately** forces a synchronization back to Redis.
- **Goal:** Prevents “split brain” scenarios where the fast cache (Redis) and persistent store (Firestore) diverge.

### 💸 Crypto gateway (NowPayments)
Full integration for USDT deposits and withdrawals.
- **Deposits:** Generate a unique address per user → receive webhook confirmation → automatically credit balance.
- **Withdrawals:** User request → Admin approval → execute on‑chain payment.
- **AML Policy (Anti-Money Laundering):** To prevent money laundering, users are **strictly required** to wager 100% of their deposited amount before requesting a withdrawal. The system tracks the "turnover" of each deposit to ensure compliance.

---

# PART 3: Admin Panel Manual

This section explains the capabilities of the Admin Panel (`/admin`), designed for full operational and financial control of the platform.

## 1. Access and security
- **Route:** `/admin`
- **Requirement:** User must have the `admin: true` claim in their Firebase Auth token.
- **Protection:** All admin actions are enforced in the backend. Calling an admin API without proper permissions returns HTTP 403.

## 2. Main dashboard (Overview)
The business “cockpit”. Shows real‑time metrics computed from Firestore and the Ledger.

### Key metrics
- **GGR (Gross Gaming Revenue):** Total staked − Total paid out.
- **NGR (Net Gaming Revenue):** GGR − Bonuses/Costs (actual net profit).
- **Total Commissions:** Cumulative revenue from platform fees.
- **Active Users:** Users with at least one bet in the last 24 hours.
- **Current Exposure:** Total money “in play” (systemic risk).

## 3. User management (`/admin/users`)
Full control over the user base.

### Features
- **Search user:** By email or UID.
- **View financial profile:**
    - `Available Balance`: Free balance.
    - `Frozen Balance`: Balance locked in active bets.
    - `Total Exposure`: Total risk.
- **Actions:**
    - **Ban/Unban:** Block/unblock access to the system.
    - **Manual Top‑up (Credit):** Manually inject balance (for testing or corrections). Creates a ledger entry with type `ADMIN_ADJUSTMENT`.
    - **Manual Debit:** Manually remove balance (for example, error correction, manual withdrawal).

## 4. Market management (`/admin/market`)
Control over sports events.

### Features
- **Force Close:** Manually close betting on an event (for example, if the match is suspended or kickoff time is wrong).
- **Void Event:** Cancel an entire event.
    - **Effect:** All bets (`open`, `matched`) are cancelled.
    - **Refund:** Funds are automatically returned to all involved users.
- **Set Result:** Manually override a match result if the API fails or reports an incorrect value.
- **Cleanup Zombie Events:** Maintenance tool to remove old events stuck in inconsistent states without active bets.

## 5. Risk and audit tools (`/admin/risk`)

### 🏥 Bet “Hospital”
Lists bets that failed during an automatic process (for example, settlement error).
- **Actions:**
    - `Retry`: Retry settlement logic.
    - `Force Refund`: Refund funds and cancel the contract.

### 🕵️ Nuclear audit
Powerful tool that scans the entire database.
- **“Run Full Audit” button:** Executes the `auditTool` script.
- **Report:** Generates a detailed summary with:
    - Users with negative balances (Red Alert).
    - Discrepancies between Ledger and actual balance.
    - “Zombie” bets (unsettled after a long time).

## 6. Treasury (`/admin/treasury`)
Management of house earnings.
- **Commission wallet:** Displays how much the platform has accumulated in fees.
- **Withdraw Fees:** Move funds from the commission wallet to an external wallet (simulated or via payment API).

## 7. System settings
- **Toggle Maintenance Mode:** Puts the entire app into maintenance (no betting allowed).
- **Fee Configuration:** Adjust the global commission percentage (for example, change from 5% to 3%).
- **Toggle AI Verification:** Enable/disable AI‑based result verification (Gemini/GPT) as a secondary check before settlement.
- **Reset Project (Danger Zone):** Development tool to “reset” the project. Deletes all bets and resets balances (useful for demos or staging).

## 8. Roadmap: Intelligent alerting system (Future)
To improve responsiveness to auto‑settlement failures, an intelligent notification system will be implemented:
1.  **Multichannel alerts:** Send notifications via **Email and WhatsApp** to the admin whenever an event enters `MANUAL_CHECK` state (unable to settle automatically).
2.  **Workflow:**
    *   Admin receives an alert such as: *“Attention: The Boca vs River event requires manual review.”*
    *   Admin logs into the panel and views the event in conflict.
    *   **AI assistance:** On the same screen, the system will display a report generated by AI agents (see section 5.3) with the most likely result found on the web, to assist the decision for `Set Result`.

## Evaluator’s quick‑start guide
For a technical reviewer evaluating this project, the recommended flow in the Admin Panel is:
1.  Create a new user and assign the Admin role (via script or database).
2.  Log in to `/admin`.
3.  Go to **Users**, find your own account, and perform a **Top‑up** of 1000.
4.  Go to the main app and create a bet.
5.  Return to Admin, **Risk/Audit** section, and observe how your exposure metrics change.
6.  Test **Void Event** on the event where you bet and verify that your balance returns to its original value.
