# Deploying kanaan-service (code only)

How the WhatsApp bot (`kanaan-service`, namespace `kanaan`) is updated from this machine,
without touching its Secret, ingress, resources or any other service on the cluster.

## Cluster access

| What | Where |
|---|---|
| Kubeconfig | `C:\Users\hp\.kube\kanaan.yaml` (Linode LKE `lke189301`, admin token - never commit it, never copy it into the repo or a temp folder) |
| kubectl | `C:\Users\hp\.kube\bin\kubectl.exe` - **v1.35.10, the same as the cluster** (a newer client warns about version skew) |
| Public URL | `https://backend-stage.labourlinksoftware.co.za/kanaan` (ingress `kanaan-service-ingress`, path rule `/kanaan`) |

If the kubeconfig is ever lost, ask for it again; it is not stored anywhere else.

```sh
export KUBECONFIG=/c/Users/hp/.kube/kanaan.yaml
K=/c/Users/hp/.kube/bin/kubectl.exe
```

## What the deployment looks like

- One pod, `Recreate` strategy: the bot is down for about a minute per rollout.
- Container `kanaan-service` (python:3.12-slim): requests 25m CPU / 96Mi, limits 250m / 256Mi.
  Init container `install` pip-installs `requirements.txt` on every start.
- The code is not an image: it is `app.tgz` in the ConfigMap `kanaan-service-bundle`. The pod
  template annotation `kanaan/bundle-sum` is what makes a new bundle roll the pod.
- Settings come from the Secret `kanaan-service-env`. A code-only deploy never changes it.
  `deploy.sh` re-creates that Secret from `whatsapp-backend/.env`. Use it only when a new setting
  is needed, with explicit approval.

## Steps (from the repo root, Git Bash)

1. **Check that nobody else deployed since the last time.** Compare the live bundle with the commit you expect to be live:

   ```sh
   L=$(mktemp -d); $K -n kanaan get configmap kanaan-service-bundle -o jsonpath='{.binaryData.app\.tgz}' | base64 -d > $L/app.tgz
   sha256sum $L/app.tgz | cut -c1-16          # = the bundle-sum in the table below
   mkdir $L/live $L/git && tar xzf $L/app.tgz -C $L/live
   git -c core.autocrlf=false archive <live commit> whatsapp-backend/app whatsapp-backend/migrations \
       whatsapp-backend/scripts whatsapp-backend/requirements.txt | tar x -C $L/git
   diff -r --strip-trailing-cr -x __pycache__ $L/live $L/git/whatsapp-backend && echo same
   ```
   Keep `$L/app.tgz`: it is the rollback.

2. **Build the bundle** from the commit to deploy (`core.autocrlf=false`, so the files keep LF):

   ```sh
   B=$(mktemp -d); mkdir $B/src
   git -c core.autocrlf=false archive <commit> whatsapp-backend/app whatsapp-backend/migrations \
       whatsapp-backend/scripts whatsapp-backend/requirements.txt | tar x -C $B/src
   tar czf $B/app.tgz -C $B/src/whatsapp-backend app migrations scripts requirements.txt
   SUM=$(sha256sum $B/app.tgz | cut -c1-16)
   ```

3. **Apply it and roll the pod.** These are the only two objects changed:

   ```sh
   $K -n kanaan create configmap kanaan-service-bundle --from-file=app.tgz="$(cygpath -m $B/app.tgz)" \
       --dry-run=client -o yaml | $K apply -f -
   $K -n kanaan patch deploy kanaan-service \
       -p "{\"spec\":{\"template\":{\"metadata\":{\"annotations\":{\"kanaan/bundle-sum\":\"$SUM\"}}}}}"
   $K -n kanaan rollout status deploy/kanaan-service --timeout=300s
   ```

4. **Migrations.** Only if `whatsapp-backend/migrations` changed (they are idempotent):
   `$K -n kanaan exec deploy/kanaan-service -c kanaan-service -- python scripts/migrate.py`.
   Dashboard (Drizzle) migrations on the hub database are a separate step. A new column must reach
   the database **before** bot code that reads it. A dropped column is dropped only **after** no
   live code reads it.

5. **Verify:**

   ```sh
   H=https://backend-stage.labourlinksoftware.co.za/kanaan
   curl -s -o /dev/null -w '%{http_code}\n' $H/health   # 200
   curl -s -o /dev/null -w '%{http_code}\n' $H/sim      # 404 - the simulator must never be live
   $K -n kanaan get pods                                 # new pod Running, 0 restarts
   $K -n kanaan logs deploy/kanaan-service -c install --tail=3
   $K -n kanaan logs deploy/kanaan-service -c kanaan-service --since=5m | grep -iE 'error|traceback'
   ```

**Rollback:** repeat step 3 with the `app.tgz` kept in step 1 and its bundle-sum.

## History

| Date | Commit | Bundle-sum | Changes |
|---|---|---|---|
| 2026-10-04 | eef1366 | | C35-C40 |
| ~2026-10-07 | 29ef826 | | C41 |
| 2026-10-12 | 1da0d69 | 44e7aa34371f8351 | C42, C43 (drizzle 0020 applied first) |
| 2026-10-16 | 30e8691 | 695aed548a9cb58b | C44 |
| 2026-11-11 | 90cfb13 | 936d46a3647f1c33 | C45, C46 (code only; drizzle 0021 not applied), C47 |

Not ours, and already there before 2026-11-11: CronJob `kanaan-hub-cron` fails every 5 minutes,
because the in-cluster `kanaan-hub` deployment is scaled to 0.
