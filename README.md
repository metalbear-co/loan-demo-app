# Loan Chaos Demo

A small, deliberately polyglot loan-application app, built to demonstrate [mirrord chaos testing](https://metalbear.co/mirrord). It shows the difference between a well-defended outgoing call and a fragile one, under the exact same kind of fault.

## Architecture

```
you (browser) → application-service (Node/TS, mirrord'd) ──HTTP──▶ credit-check-service (Go)  ──TCP──▶ postgres
                                                           └─HTTP──▶ fraud-check-service (Python) ──TCP──▶ redis
```

- **application-service** — serves a one-page form (id number, name, requested amount) and `POST /apply`, which calls both downstream services and combines the results into an approve/deny decision.
- **credit-check-service** — looks up a credit score in Postgres by id number.
- **fraud-check-service** — looks up a fraud risk rating in Redis by id number.

Seeded test IDs — this is exactly what's stored in each database, nothing more:

| id_number | name (Postgres `credit_scores.name`) | credit score (Postgres `credit_scores.score`) | fraud risk (Redis `fraud:<id_number>`) |
|---|---|---|---|
| 1001 | Alice Chen | 720 | low |
| 1002 | Bob Martinez | 580 | low |
| 1003 | Carla Diaz | 700 | high |
| 1004 | David Okafor | 810 | low |
| 1005 | Priya Nair | 780 | medium |

(see `credit-check-service/seed.sql` and `fraud-check-service/seed.py`)

Neither database stores an approved amount — that's computed at request time in `application-service`, from the score and risk above. `maxApprovableAmount` (`application-service/src/index.ts`) maps credit score to a base cap (≥750 → $50k, ≥650 → $15k, ≥550 → $5k, else $0), halves it for medium fraud risk, and zeroes it for high risk. The request is approved only if the requested amount is under that cap:

| id_number | computed cap |
|---|---|
| 1001 | $15,000 |
| 1002 | $5,000 |
| 1003 | $0 (denied outright — fraud risk high) |
| 1004 | $50,000 |
| 1005 | $25,000 (780 alone would qualify for $50k, but medium risk halves it) |

So id `1002` is approved for a $3,000 request but denied for a $15,000 one, even though nothing in either database changed — the amount field is what moves the outcome.

## The planted bug

`application-service` calls its two dependencies very differently on purpose:

- `getCreditScore` (`application-service/src/creditClient.ts`) — 2s timeout per attempt, 3 retries with exponential backoff.
- `getFraudRisk` (`application-service/src/fraudClient.ts`) — a plain `fetch`, no timeout, no retry.

Both look reasonable in a code review. The difference only shows up once the dependency actually misbehaves — which is exactly what chaos rules let you do on demand, without waiting for it to happen in production.

Only `application-service`'s outgoing connections are affected by chaos rules when *it* is the mirrord target — `credit-check-service`'s and `fraud-check-service`'s own connections to their databases are unaffected unless you mirror those services directly (see scenario 4).

## Local sanity check (no k8s, no mirrord)

```bash
docker compose up --build
open http://localhost:3000
```

This just proves the app works end to end before you deal with the cluster.

## Deploy to a cluster

Any Kubernetes cluster works, including a local kind cluster. The chaos scenarios below do not need the Ingress or an ingress controller, because you reach the app through the local process rather than through the cluster.

1. Deploy. The images referenced by `k8s/kustomization.yaml` are already published, so this works without building anything:

   ```bash
   kubectl apply -k k8s/
   kubectl -n loan-demo get pods -w
   ```

   Postgres seeds itself automatically on first boot (`/docker-entrypoint-initdb.d`). Redis is seeded by the `redis-seed` Job. If it errors because Redis wasn't ready yet, just re-run it:

   ```bash
   kubectl -n loan-demo delete job redis-seed
   kubectl apply -n loan-demo -f k8s/redis-seed-job.yaml
   ```

2. Only if you change service code, or your nodes are arm64: build and push your own images, then point `k8s/kustomization.yaml`'s `images:` section at them. The published images are `linux/amd64`, so on an arm64 cluster (including kind on an Apple Silicon Mac) build locally instead:

   ```bash
   for svc in credit-check-service fraud-check-service application-service; do
     docker build -t loan-chaos-demo-$svc:local ./$svc
   done
   # for kind, load them into the node rather than pushing to a registry:
   for svc in credit-check-service fraud-check-service application-service; do
     kind load docker-image loan-chaos-demo-$svc:local
   done
   ```

## Running the chaos scenarios

Run `application-service` locally against the cluster:

```bash
cd application-service
npm install
mirrord exec -f mirrord.json -- npm run dev
```

Every chaos command needs the session ID. mirrord prints it when it is attached to a terminal, but not when output is piped or when the session is started from an IDE, so the reliable way to get it is:

```bash
mirrord session list
```

Export it:

```bash
export SESSION_ID='<session id>'
```

Open `http://localhost:3000` and submit a known id_number (e.g. `1001`) to confirm the baseline works.

### 1. The resilient path

Slow `credit-check-service` down, but stay under the two second timeout `getCreditScore` sets on each attempt:

```bash
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/01-credit-check-resilient.json
```

Submit the form again. It still succeeds, just slower, because 1200ms sits under the client's 2s per-attempt timeout. Watch `application-service`'s console, or check `mirrord ui` for the traffic.

Now push the same dependency past what any retry policy can absorb:

```bash
mirrord chaos delete -s $SESSION_ID
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/05-credit-check-total-outage.json
```

Submit the form again and it fails in well under a second:

```json
{"error":"credit-check-service unreachable after 3 attempts: fetch failed"}
```

This is worth sitting with. Retries only buy you anything against a fault that is intermittent. Against a dependency that is 100% down, three attempts with backoff produce the same failure the first attempt would have, slightly later. Retry logic is not a substitute for a fallback.

Remove the rule when done:

```bash
mirrord chaos delete -s $SESSION_ID
```

### 2. The bug

Add heavy latency to `fraud-check-service` instead:

```bash
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/02-fraud-check-hang.json
```

Submit the form. It just spins, no error, no timeout, nothing, because `getFraudRisk` never bounded the call. Same category of fault as scenario 1, opposite outcome, because this call path isn't defended.

### 3. Partial failure

Swap in `chaos-rules/03-fraud-check-partial.json` (same latency, `percentage: 30`) to show it's not all-or-nothing. Submit the form a dozen times: some applications go through instantly and some hang for eight seconds or more, with nothing in the request to tell you which you're about to get. That is a far harder bug to notice than a service that is simply down, and the reason it is worth testing for deliberately.

### 4. Chaos at a hop you are not running

Chaos rules apply to the outgoing connections of the process you attach them to, and a session can reach further than the one service you started. Stop the `application-service` session and run `credit-check-service` locally instead:

```bash
cd ../credit-check-service
mirrord exec -f mirrord.json -- go run main.go
```

Get the new session ID with `mirrord session list`, then slow down that service's own Postgres query:

```bash
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/04-postgres-latency-bonus.json
```

Now send a loan application through the cluster, carrying your session header:

```bash
kubectl -n loan-demo port-forward svc/application-service 3001:3000
```

```bash
curl -X POST localhost:3001/apply \
  -H 'Content-Type: application/json' \
  -H "baggage: mirrord-session=$USER" \
  -d '{"id_number":"1001","amount":10000}'
```

It fails after 6.7s:

```json
{"error":"credit-check-service unreachable after 3 attempts: The operation was aborted due to timeout"}
```

The deployed `application-service` forwarded the `baggage` header, `credit-check-service` stole the request to your local copy on the strength of it, and your copy met the injected Postgres latency. Five seconds per read is well past the two second per-attempt timeout in `getCreditScore`, so the retries that carried it through scenario 1 cannot carry it through this.

Send the same request without the header and it is approved in around 10ms, because every hop then stays in the cluster. The fault follows your session exactly as far as your session reaches, and no further.

### 5. Fixing the bug, with the fault still applied

Scenarios 2 and 3 show `getFraudRisk` failing because nothing bounds it. Fixing that is a
two line change, and the point of this scenario is that you can make it without touching the
rule.

Take the dependency away entirely, so both versions of the client answer immediately and the
only thing that differs between runs is your code:

```bash
mirrord chaos delete -s $SESSION_ID
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/06-fraud-check-outage.json
```

Submit the form. The application fails outright, because an unbounded call to a dependency
that resets has nothing to fall back on.

Now bound the call and give it a defined answer for when the bound is exceeded, in
`application-service/src/fraudClient.ts`:

```ts
const res = await fetch(`${FRAUD_SERVICE_URL}/fraud/${idNumber}`, {
  signal: AbortSignal.timeout(TIMEOUT_MS),
});
```

```ts
return { id_number: idNumber, risk: "unknown" };
```

`/apply` turns an unknown rating into a manual review rather than an approve or deny, which
is the right business answer: not approved, not denied, escalated. Submit the form again and
you get a decision instead of an error, with the same rule still in place.

The finished version of this client is on the `resilient-fraud-client` branch if you would
rather read it than write it.

Clean up rules any time with:

```bash
mirrord chaos delete -s $SESSION_ID
```

## Rule semantics worth knowing

Two things about how rules are evaluated will otherwise look like bugs:

- **A latency value is charged per operation, not per request.** Every read pays `read_ms` and every write pays `write_ms`, so a request that reads several times pays the delay on each one. That is why `read_ms: 3000` against the Postgres call in scenario 4 lands at roughly 6s rather than 3s. Set the number by measuring the effect you want, not by arithmetic.
- **`percentage` is rolled per operation, not per request or per connection.** Every connect, read and write that a rule matches gets its own independent roll, so the share of affected requests does not track the configured number. Two runs of scenario 3 at `percentage: 30` gave four slow responses out of twelve, and six.
