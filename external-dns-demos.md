# Self-Service Demo DNS on metalbear.dev (external-dns)

Setup date: 2026-08-06. Requested by Arsh for chaos-testing demos on Civo; works for any demo cluster on any provider.

## How it works

A GCP service account (`external-dns-demos@metalbear-dns.iam.gserviceaccount.com`) has:
- `roles/dns.admin` scoped to the `metalbear-dev` zone only (per-zone IAM)
- `roles/dns.reader` at project level on `metalbear-dns` (external-dns needs to list zones; the project contains only this one zone)

The JSON key for the SA is shared via 1Password (never commit it anywhere). Anyone with the key installs external-dns in their cluster and gets automatic DNS records under `metalbear.dev` by annotating a Service or Ingress. Safety properties:
- `policy: upsert-only` — external-dns never deletes records
- TXT ownership registry — external-dns only modifies records it created itself, so the existing records (`argocd-playground` A record, `playground`/`staging`/`sandcastle` NS delegations) can't be touched
- No manual zone access is granted; the key is only used by external-dns and (optionally) cert-manager

## One-time GCP setup (Eyal, already done if the SA exists)

```bash
gcloud iam service-accounts create external-dns-demos \
  --project=metalbear-dns \
  --display-name="external-dns for self-service demo clusters"

gcloud dns managed-zones add-iam-policy-binding metalbear-dev \
  --project=metalbear-dns \
  --member="serviceAccount:external-dns-demos@metalbear-dns.iam.gserviceaccount.com" \
  --role=roles/dns.admin

gcloud projects add-iam-policy-binding metalbear-dns \
  --member="serviceAccount:external-dns-demos@metalbear-dns.iam.gserviceaccount.com" \
  --role=roles/dns.reader

gcloud iam service-accounts keys create ~/Downloads/external-dns-demos-key.json \
  --iam-account=external-dns-demos@metalbear-dns.iam.gserviceaccount.com
# → upload key to 1Password, then delete the local file
```

## Per-cluster setup (Arsh / anyone with the key)

1. Get `external-dns-demos-key.json` from 1Password.

2. Create the namespace and secret:

```bash
kubectl create namespace external-dns
kubectl create secret generic external-dns-gcp -n external-dns \
  --from-file=credentials.json=external-dns-demos-key.json
```

3. Install external-dns (official kubernetes-sigs chart). Save as `external-dns-values.yaml` — **change `txtOwnerId` to a unique name per cluster**:

```yaml
provider:
  name: google
extraArgs:
  - --google-project=metalbear-dns
  - --google-zone-visibility=public
policy: upsert-only
registry: txt
txtOwnerId: CHANGE-ME-cluster-name
domainFilters:
  - metalbear.dev
sources:
  - service
  - ingress
env:
  - name: GOOGLE_APPLICATION_CREDENTIALS
    value: /etc/secrets/service-account/credentials.json
extraVolumes:
  - name: google-service-account
    secret:
      secretName: external-dns-gcp
extraVolumeMounts:
  - name: google-service-account
    mountPath: /etc/secrets/service-account/
    readOnly: true
```

```bash
helm repo add external-dns https://kubernetes-sigs.github.io/external-dns/
helm install external-dns external-dns/external-dns -n external-dns -f external-dns-values.yaml
```

4. Annotate the Service (or Ingress) you want a hostname for:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: chaos-app
  annotations:
    external-dns.alpha.kubernetes.io/hostname: chaos.metalbear.dev
spec:
  type: LoadBalancer
  ...
```

The A record appears a minute or two after the load balancer gets its IP. Check logs with `kubectl logs -n external-dns deploy/external-dns` if it doesn't.

## Optional: TLS via cert-manager (DNS-01)

```bash
helm repo add jetstack https://charts.jetstack.io
helm install cert-manager jetstack/cert-manager -n cert-manager --create-namespace --set crds.enabled=true
# the secret must also exist in the cert-manager namespace:
kubectl create secret generic external-dns-gcp -n cert-manager \
  --from-file=credentials.json=external-dns-demos-key.json
```

```yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: arshs@metalbear.com
    privateKeySecretRef:
      name: letsencrypt-account-key
    solvers:
      - dns01:
          cloudDNS:
            project: metalbear-dns
            serviceAccountSecretRef:
              name: external-dns-gcp
              key: credentials.json
```

Then request certs by adding `cert-manager.io/cluster-issuer: letsencrypt` to an Ingress, or a `Certificate` resource for Service-based setups.

## Caveats

- **Stale records accumulate.** upsert-only means deleting a cluster leaves its records behind. Prune occasionally: `gcloud dns record-sets list --zone=metalbear-dev --project=metalbear-dns` and delete leftovers (only ones with a matching external-dns TXT record; never touch the NS delegations or `argocd-playground`).
- **Unique `txtOwnerId` per cluster**, or two clusters claiming the same hostname will fight.
- **Key rotation**: if the key leaks, `gcloud iam service-accounts keys list/delete` on the SA; blast radius is DNS records under metalbear.dev only.
