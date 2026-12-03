# Saxon AI Compass

<img src="./compass.png" width="96" height="96" alt="Saxon AI Compass logo">

Saxon AI Compass brings AI spend visibility, model routing and optimization,
and governance into one workspace.

Run the pilot from the repository root with Python 3.10 or later. It uses the sample Azure OpenAI and Amazon Bedrock exports and requires no cloud credentials.

```bash
python3 src/ai-finops/reconcile.py \
  --usage src/ai-finops/sample-usage.csv \
  --billing src/ai-finops/sample-billing.csv
```

The sample reports USD 0.465 billed, USD 0.065 allocated, and USD 0.400 unallocated. The allocated amount includes a USD 0.005 credit and USD 0.013 spent on a failed run. Two providers contributed to one successful run, so its workflow reports USD 0.065 in allocated cost per success, including failed-run spend.

## Input contract

Prepare two UTF-8 CSV exports with the headers in the sample files. Use one billing period per invocation and include all relevant usage for that period.

- Both files use the same provider, account, resource, SKU, billing date, and currency identifiers for matching. Dates use `YYYY-MM-DD` in the billing export's day boundary. Currencies use three uppercase letters. The report totals each currency independently.
- Map billing fields from the provider export or FinOps Hubs FOCUS dataset. Use billed cost, preserve signed credits, and supply a unique, stable charge ID for every line. This pilot takes normalized CSV and can accept any provider identifier.
- Supply a unique event ID per usage row. Set the team, workflow, currency, and final outcome consistently across all events in a run. Use `success` or `failure` as the outcome. Split events across rows when they use different billing SKUs. Supply a nonnegative estimated cost for each row in the billing currency.
- Cost fields support six decimal places. The report stores amounts as integer millionths of the relevant currency.

## How to read the report

The pilot allocates each charge across matching usage in proportion to estimated cost. Exact integer arithmetic keeps the sum of allocations and residuals equal to the billed amount, including credits. Charges with no matching usage or no positive allocation weights remain unallocated. Each charge lists its source CSV line and the usage records that received its allocations.

Allocated cost per success divides known allocated workflow costs, including failed attempts, by distinct successful runs. If the workflow has unmatched events or zero successes, the metric is null. Review unallocated billed amounts separately. A matched group still depends on the completeness of the exported usage.

This is a batch pilot. The inputs are pre-normalized and the outcome comes from the application. Live provider connectors, a telemetry collector, budget enforcement, and automatic pricing are future integration points.

## Open the sample console

From the repository root, run `python3 src/ai-finops/serve.py` and open
`http://127.0.0.1:3000`. The console runs the same reconciliation against
the sample CSVs and offers workload search, provider filtering, expandable
billing records, and a downloadable JSON report. The server binds to
loopback by default and is intended for local development.

## Load your own data and team budgets

```bash
python3 src/ai-finops/serve.py --usage usage.csv --billing billing.csv --budgets budgets.csv
```

The server loads a snapshot at startup. Restart it to load updated exports.
Omit `--budgets` to view an imported report without budget limits. When you run
the console with no arguments, it uses the three bundled sample files.

Use the columns in `sample-budgets.csv` for your optional budget file. Each row
specifies a team, calendar month, currency, spend basis (`estimated` or
`allocated`), and positive cost limit. Alerts appear in the console at 80%
of the limit and again at 100%. An allocated budget with unmatched usage is
marked incomplete when it falls below the limit. A month without usage is
marked as having no data. Budget alerts are informational and apply only
to the imported snapshot.

## Fetch a provider billing snapshot

Configure a cloud provider to publish a FOCUS CSV export and authenticate its
CLI with read access to the object. The ingestion command downloads a specific
object and atomically replaces the normalized billing snapshot. Run it again
when the export is refreshed.

```bash
python3 src/ai-finops/ingest.py --source s3://billing-bucket/daily-focus.csv.gz \
  --provider aws --output billing.csv
```

For Azure Storage, use `az://account/container/object.csv` with Azure CLI
storage data access. For Google Cloud Storage, use `gs://bucket/object.csv`
with an authenticated gcloud CLI. Use `azure`, `aws`, or `gcp` consistently in
the corresponding telemetry. This adapter accepts a single CSV or gzip CSV
with one UTC day per charge period. It requires an existing export and does
not discover partitions or resample longer charge periods.

## Require enterprise sign-in

Deploy [OAuth2 Proxy](https://oauth2-proxy.github.io/oauth2-proxy/) with the
enterprise OIDC issuer, client ID and secret, an explicit allowed email domain
or group policy, and a secure session cookie. Set its upstream to
`http://127.0.0.1:3000/`, listen on loopback port 4180, and enable
`--set-xauthrequest=true`. Put only the OAuth2 Proxy behind your HTTPS ingress.
Register the external `/oauth2/callback` URL with the identity provider.
Keep both local service ports inaccessible from untrusted networks.

```bash
python3 src/ai-finops/serve.py --oidc-proxy-port 4180
```

The console verifies the proxy session before serving pages or data.
The proxy policy defines who can use this single workspace. Per-team roles
and tenant isolation are outside this preview.

## Enforce a gateway allowance

Set `AIFINOPS_AZURE_OPENAI_KEY` through your deployment secret store. Start
the OIDC-protected server with a fixed Azure OpenAI chat completions deployment
URL. Use a persistent local SQLite file with restricted filesystem access.

```bash
python3 src/ai-finops/serve.py --oidc-proxy-port 4180 \
  --gateway-endpoint "$AZURE_CHAT_COMPLETIONS_URL" \
  --gateway-db gateway.sqlite --gateway-monthly-micros 1000000 \
  --gateway-call-micros 10000 --gateway-output-tokens 256
```

An authenticated session can send JSON with a single `prompt` string to
`POST /api/gateway/chat`. The gateway reserves the configured per-call
allowance before dispatch and returns HTTP 402 when the shared UTC monthly
limit is exhausted. It keeps reservations for failed or timed-out provider
requests because those requests can still incur charges. Set the per-call
allowance to a conservative upper bound for the configured deployment and
request limits. This controls reserved spend, while realized provider cost
is still reconciled from billing data. Calls made directly to the provider
are outside the gateway's control.

### Import from the console or API

Open **Import data** in the console. Download the CSV templates, replace their
example rows with your normalized data, and choose your billing and usage
files. You can also provide a budget CSV. Select **Reconcile files** and use
**Export report** to keep the result.

For automation, send `POST /api/import` with `Content-Type: application/json`
and the keys `billing`, `usage`, and optionally `budgets`. Each value is the
UTF-8 CSV content as a JSON string. The request limit is 12 MiB including JSON
encoding. In OIDC mode, the endpoint requires a valid proxy session. It returns
the reconciled report on success or a validation error on HTTP 400.

Imports produce reports on demand. The server deletes its temporary CSVs after
processing, and refreshing the console restores the original server report.

## Configure an Auto Router

Open **Model routing** in the console and try the bundled `support-auto` alias.
The preview returns a deployment and its proposed budget reservation without
sending the prompt to a provider. The current rule uses UTF-8 prompt length
as a deterministic admission criterion. It does not infer semantic complexity.

Download the routing template and edit a copy. The `models` map contains
operator-managed Azure chat endpoints, environment variable names for provider
keys, per-call allowance in billing-currency micros, and output token limits.
The `routers` map gives each alias a standard and extended deployment, the
byte threshold, and optional exact OIDC group names. A nonempty group list
requires a group returned by OAuth2 Proxy in `X-Auth-Request-Groups`. An empty
group list permits all sessions allowed by the application. The gateway shares
one monthly ledger across its configured deployments.

```bash
python3 src/ai-finops/serve.py --router-config routes.json
```

To dispatch through configured routes, add `--router-live --oidc-proxy-port 4180
--gateway-db gateway.sqlite --gateway-monthly-micros 1000000` and configure the
provider key environment variables. Send an authenticated request to
`POST /api/gateway/chat` with JSON such as
`{"model":"support-auto","prompt":"Summarize this ticket."}`. The alias
selects the deployment before reserving its allowance. Existing clients can
continue omitting `model` when a fixed gateway endpoint is configured.

## Organize agents and tool access

Under **Build**, register an agent with its owner and version, and add tools
to the catalog with their server or integration name. Open the agent record
to grant or revoke tool access or pause the agent. Under **Run**, select
**Policy check** to simulate a request. Active agents are denied access to
tools until they are explicitly allowed. Paused agents are denied all tools.

The registry and its allowlists are saved in the current browser. The policy
check does not execute MCP calls or enforce its decision in a live gateway.
Under **Observe**, **Usage activity** shows recorded events from the current
reconciliation report, with an outcome filter.
