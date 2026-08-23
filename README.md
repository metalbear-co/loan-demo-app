# Loan Demo App

A small loan-application app across three services and two datastores, used to try [mirrord](https://metalbear.co/mirrord) against a running cluster.

## Architecture

```
you (browser) → application-service (Node/TS) ──HTTP──▶ credit-check-service (Go)  ──TCP──▶ postgres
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

## Local sanity check (no k8s, no mirrord)

```bash
docker compose up --build
open http://localhost:3000
```

This just proves the app works end to end before you deal with the cluster.

## Deploy to a cluster

Any Kubernetes cluster works, including a local kind cluster. You do not need the Ingress or an ingress controller, because you reach the app with `kubectl port-forward` to its Service.

1. Deploy. The images referenced by `k8s/kustomization.yaml` are already published, so this works without building anything:

   ```bash
   kubectl apply -k k8s/
   kubectl -n loan-demo get pods -w
   ```

   Postgres seeds itself automatically on first boot (`/docker-entrypoint-initdb.d`). Redis is seeded by the `redis-seed` Job, which waits for Redis to accept connections before it runs and retries if it still fails, so it needs no intervention.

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
