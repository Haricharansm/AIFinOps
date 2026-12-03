const get = (id) => document.getElementById(id);
const providerNames = { azure: "Azure OpenAI", aws: "Amazon Bedrock" };

function element(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function money(micros, currency) {
  return new Intl.NumberFormat("en", {
    style: "currency", currency, maximumFractionDigits: 6,
  }).format(micros / 1_000_000);
}

function details(title, value, lines) {
  const block = element("details", "");
  const summary = element("summary", "");
  summary.append(element("strong", title), element("span", value, "metadata"));
  block.append(summary);
  const list = element("ul", "", "detail-lines");
  list.append(...lines.map((line) => element("li", line)));
  block.append(list);
  return block;
}

function render(report) {
  get("workspace").textContent = report.sample ? "Sample workspace" : "Imported workspace";
  const budgetList = get("budget-list");
  budgetList.replaceChildren();
  get("metrics").replaceChildren();
  get("workload-search").value = "";
  get("provider").replaceChildren(new Option("All providers", ""));
  document.querySelector(".bar").hidden = false;
  document.querySelector(".legend").hidden = false;
  const budgetLabels = {
    no_data: "No usage data", limit_reached: "Limit reached",
    incomplete: "Incomplete allocation", near_limit: "Near limit", within_limit: "Within limit",
  };
  for (const budget of report.budgets) {
    const basis = budget.basis === "estimated" ? "Estimated spend" : "Allocated spend";
    budgetList.append(details(budget.team + " · " + budget.month, budgetLabels[budget.status], [
      basis + ": " + money(budget.spend_micros, budget.currency),
      "Budget: " + money(budget.limit_micros, budget.currency),
      "Unmatched usage events: " + budget.unmatched_events,
    ]));
  }
  if (!report.budgets.length) budgetList.append(element("p", "No team budgets configured."));
  const currencies = Object.entries(report.currency_totals_micros);
  const dates = [...new Set(report.charges.concat(report.usage).map((row) => row.date))].sort();
  get("period").textContent = dates.length > 1 ? dates.at(0) + " to " + dates.at(-1) : dates.at(0) ?? "Sample report";
  for (const [currency, totals] of currencies) {
    for (const [key, label] of Object.entries({
      billed: "Billed spend", allocated: "Allocated spend",
      unallocated: "Unallocated spend", estimated: "Estimated usage",
    })) {
      const card = element("article", "", "metric");
      card.append(element("span", label + " · " + currency), element("strong", money(totals[key], currency)));
      get("metrics").append(card);
    }
  }

  const [currency, totals] = currencies[0] ?? [];
  const breakdown = get("allocation-summary");
  if (currencies.length === 1 && totals.billed > 0 && totals.allocated >= 0 && totals.unallocated >= 0) {
    const share = totals.allocated / totals.billed;
    breakdown.textContent = money(totals.allocated, currency) + " allocated out of " + money(totals.billed, currency) + " billed";
    get("allocated-bar").style.width = (share * 100) + "%";
  } else {
    breakdown.textContent = "See allocation totals by currency above.";
    document.querySelector(".bar").hidden = true;
    document.querySelector(".legend").hidden = true;
  }

  function renderWorkloads() {
    const query = get("workload-search").value.trim().toLowerCase();
    const rows = report.workflows.filter((row) => (row.workflow + " " + row.team).toLowerCase().includes(query));
    get("workload-list").replaceChildren(...rows.map((row) => {
      const usage = report.usage.filter((event) => event.workflow === row.workflow && event.team === row.team && event.currency === row.currency);
      const providers = [...new Set(usage.map((event) => providerNames[event.provider] ?? event.provider))];
      const unitCost = row.allocated_micros_per_success === null
        ? "Cost per success unavailable" : money(row.allocated_micros_per_success, row.currency) + " per success";
      return details(row.workflow, row.team + " · " + unitCost, [
        "Providers: " + providers.join(", "),
        "Successful runs: " + row.successful_runs,
        "Allocated spend: " + money(row.allocated_micros, row.currency),
        "Failed-run spend: " + money(row.failed_run_allocated_micros, row.currency),
        "Unmatched usage events: " + row.unmatched_events,
      ]);
    }));
    if (!rows.length) get("workload-list").append(element("p", "No workloads match your search."));
  }

  const provider = get("provider");
  for (const name of new Set(report.charges.map((charge) => charge.provider))) {
    provider.add(new Option(providerNames[name] ?? name, name));
  }

  function renderCharges() {
    const charges = report.charges.filter((charge) => !provider.value || charge.provider === provider.value);
    get("charge-list").replaceChildren(...charges.map((charge) => details(
      charge.charge_id,
      (providerNames[charge.provider] ?? charge.provider) + " · " + money(charge.billed_micros, charge.currency),
      [
        "Source: " + charge.source.file.split(/[\\/]/).at(-1) + ", line " + charge.source.line,
        "Resource and SKU: " + charge.resource + " · " + charge.sku,
        "Unallocated: " + money(charge.unallocated_micros, charge.currency),
        ...charge.allocations.map((item) => item.event_id + " · " + item.run_id + " · " + money(item.allocated_micros, charge.currency)),
      ],
    )));
    if (!charges.length) get("charge-list").append(element("p", "No billing charges found."));
  }

  get("workload-search").oninput = renderWorkloads;
  provider.onchange = renderCharges;
  renderWorkloads();
  renderCharges();
}

function markCurrentSection() {
  const selected = location.hash || "#overview";
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === selected) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}

window.addEventListener("hashchange", markCurrentSection);
markCurrentSection();

let reportDownload;
fetch("/api/report")
  .then((response) => {
    if (!response.ok) throw new Error("Report unavailable");
    return response.json();
  })
  .then((report) => {
    if (reportDownload) return;
    render(report);
    get("report").hidden = false;
    get("status").hidden = true;
    if (location.hash) get(location.hash.slice(1))?.scrollIntoView();
  })
  .catch(() => { if (!reportDownload) get("status").textContent = "The reconciliation report could not load. Refresh to try again."; });


const importForm = get("import-form");
importForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = importForm.querySelector("button");
  const status = get("import-status");
  button.disabled = true;
  status.textContent = "Reconciling files…";
  try {
    const files = [...new FormData(importForm)].filter(([, file]) => file.name);
    const maxBytes = 12 * 1024 * 1024;
    if (files.reduce((bytes, [, file]) => bytes + file.size, 0) > maxBytes) {
      throw new Error("Choose CSVs totaling less than 12 MiB.");
    }
    const payload = Object.fromEntries(await Promise.all(files.map(async ([key, file]) => [key, await file.text()])));
    const body = JSON.stringify(payload);
    if (new Blob([body]).size > maxBytes) throw new Error("The encoded CSVs exceed the 12 MiB import limit.");
    const response = await fetch("/api/import", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new Error(problem.error || "Import failed (HTTP " + response.status + ").");
    }
    const report = await response.json();
    render(report);
    if (reportDownload) URL.revokeObjectURL(reportDownload);
    reportDownload = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    get("export").href = reportDownload;
    get("report").hidden = false;
    get("status").hidden = true;
    status.textContent = "Imported " + report.charges.length + " billing records and " + report.usage.length + " usage events.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
