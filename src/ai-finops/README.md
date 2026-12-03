# AI FinOps reconciliation pilot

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
