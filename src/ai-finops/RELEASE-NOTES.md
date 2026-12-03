# Saxon AI Compass v0.1.0 preview

This first preview includes the finance console and batch reconciliation CLI.
It uses sample Azure OpenAI and Amazon Bedrock billing and usage to demonstrate
workflow allocation across providers.

## What's included

- Spend overview for billed, estimated, allocated, and unallocated costs.
- Searchable workflow inventory with successful runs, failed-run spend, and
  allocated cost per successful run.
- Provider filters and expandable billing records with source CSV references.
- Downloadable JSON report with signed credits and allocation details.
- Monthly team budget alerts based on estimated or allocated spend.

## Download and run

You need repository access and Python 3.10 or later. Download the source ZIP
from the release page when the release is published, extract it, and open a
terminal in the extracted repository folder. You can also clone the repository.

```bash
gh repo clone Haricharansm/AIFinOps
cd AIFinOps
```

Start the sample console.

```bash
python3 src/ai-finops/serve.py
```

Open `http://127.0.0.1:3000` in your browser. Look for USD 0.465 billed,
USD 0.065 allocated, and USD 0.400 unallocated. Expand the ticket-resolution
workflow to see its cost per success. Select **Export report** to download
the audit data. Press **Ctrl+C** in the terminal to stop the server.

On Windows, use `py -3` if `python3` isn't available. If port 3000 is in use,
pass `--port 3001` and open `http://127.0.0.1:3001`.

## Use your own billing and usage data

Prepare normalized CSV files using the [input contract](README.md#input-contract).
Then run the CLI.

```bash
python3 src/ai-finops/reconcile.py --usage usage.csv --billing billing.csv > report.json
```

Review unallocated charges and unmatched usage before using the report for
showback or chargeback. To use your CSVs in the console and configure monthly
team limits, follow the [setup guide](README.md#load-your-own-data-and-team-budgets).

## Integration preview

- Fetch an existing daily FOCUS CSV export from Azure Blob Storage, Amazon S3,
  or Google Cloud Storage using a cloud CLI identity.
- Protect the console and API with an enterprise OIDC session through OAuth2 Proxy.
- Route Azure OpenAI chat through a persistent, shared monthly allowance.

See the [setup guide](README.md) for credentials, commands, and coverage.
Cloud and identity deployment require environment-specific configuration.

See the [licensing notice](NOTICE.md) for proprietary and upstream terms.

### Browser data import

Import normalized billing, usage, and optional budget CSVs from the console.
Download templates, view validation errors, and export the resulting report.
Scripts can use the same reconciliation flow through `POST /api/import`.

### Model routing

Configure named routing aliases and Azure deployments with a JSON catalog.
The console can preview deployment selection and its proposed reservation.
When live routing is enabled, the authenticated gateway applies the router's
group policy and reserves the selected deployment's allowance before dispatch.

### Saxon workspace

The console now uses Saxon navy and orange and groups its navigation into
Build, Run, Observe, and Admin. Register agents and tool metadata, configure
allowlists, simulate policy decisions, and inspect imported usage events.
Registry changes are browser-local.
