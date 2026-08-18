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

## Deploy to your Civo cluster

1. Build and push each image to a registry your cluster can pull from, then point `k8s/kustomization.yaml`'s `images:` section at it (or `newTag`/`newName` overrides per image):

   ```bash
   for svc in credit-check-service fraud-check-service application-service; do
     docker build -t <registry>/<you>/loan-chaos-demo-$svc:latest ./$svc
     docker push <registry>/<you>/loan-chaos-demo-$svc:latest
   done
   ```

2. Deploy:

   ```bash
   kubectl apply -k k8s/
   kubectl -n loan-demo get pods -w
   ```

   Postgres seeds itself automatically on first boot (`/docker-entrypoint-initdb.d`). Redis is seeded by the `redis-seed` Job — if it errors because Redis wasn't ready yet, just re-run it:

   ```bash
   kubectl -n loan-demo delete job redis-seed
   kubectl apply -n loan-demo -f k8s/redis-seed-job.yaml
   ```

## Running the chaos scenarios

Run `application-service` locally against the cluster:

```bash
cd application-service
npm install
mirrord exec -f mirrord.json -- npm run dev
```

It prints a session ID — export it:

```bash
export SESSION_ID='<session id from output>'
```

Open `http://localhost:3000` and submit a known id_number (e.g. `1001`) to confirm the baseline works.

### 1. The resilient path

Break `credit-check-service`'s connection outright:

```bash
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/01-credit-check-resilient.json
```

Submit the form again. It still succeeds, just slower — watch `application-service`'s console log the retry attempts, or check `mirrord ui` for the traffic. Remove the rule when done:

```bash
mirrord chaos delete -s $SESSION_ID
```

### 2. The bug

Add heavy latency to `fraud-check-service` instead:

```bash
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/02-fraud-check-hang.json
```

Submit the form. It just spins — no error, no timeout, nothing, because `getFraudRisk` never bounded the call. Same category of fault as scenario 1, opposite outcome, because this call path isn't defended.

### 3. Partial failure (stretch)

Swap in `chaos-rules/03-fraud-check-partial.json` (same latency, `percentage: 30`) to show it's not all-or-nothing: most applications still go through fine, roughly 1 in 3 silently hangs — a much harder bug to notice without deliberately testing for it.

### 4. Bonus — chaos at a different layer

Chaos rules only affect the mirrord target's own outgoing connections. To prove that, stop the `application-service` session and instead mirror `credit-check-service` directly:

```bash
cd ../credit-check-service
mirrord exec -f mirrord.json -- go run main.go
```

Export the new session ID, then target Postgres itself:

```bash
mirrord chaos add -s $SESSION_ID -f ../chaos-rules/04-postgres-latency-bonus.json
```

Hit `credit-check-service` directly (`curl localhost:8080/credit/1001`), or submit the form again through the in-cluster `application-service` — either way, `credit-check-service`'s query to Postgres is now slow. Since `application-service`'s call to `credit-check-service` still has its own 2s timeout + retries, the top-level request should still recover, even though the fault is now two hops away from where you're looking. This is the point: chaos testing isn't tied to whichever service happens to be "front door" — you can drop it in at any hop and test that hop's own dependency in isolation.

Clean up rules any time with:

```bash
mirrord chaos delete -s $SESSION_ID
```
