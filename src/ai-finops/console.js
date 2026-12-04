const get = (id) => document.getElementById(id);
const providerNames = {
  __proto__: null,
  azure: "Azure OpenAI", aws: "Amazon Bedrock", gcp: "Google Cloud",
  openai: "OpenAI", anthropic: "Anthropic", cursor: "Cursor",
};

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
  renderSpendExplorer(report);
  get("workspace").textContent = report.connection_sources ? "Connected billing" : report.sample ? "Sample workspace" : "Imported workspace";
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

  const outcome = get("activity-outcome");
  outcome.value = "";
  function renderActivity() {
    const events = report.usage.filter((event) => !outcome.value || event.outcome === outcome.value);
    const visible = events.slice(0, 100).map((event) => details(
      event.event_id,
      event.workflow + " · " + event.outcome + " · " + (providerNames[event.provider] ?? event.provider),
      [
        "Run: " + event.run_id + " · " + event.date,
        "Estimated: " + money(event.estimate, event.currency),
        event.matched ? "Allocated: " + money(event.allocated, event.currency) : "No matching billing allocation",
      ],
    ));
    const list = get("activity-list");
    list.replaceChildren(...visible);
    if (!events.length) list.append(element("p", "No events match this outcome."));
    if (events.length > 100) list.prepend(element("p", "Showing the first 100 of " + events.length + " events."));
  }
  outcome.onchange = renderActivity;
  renderActivity();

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
    if (response.headers.get("X-AIFinOps-Save-Enabled") === "true") {
      get("save-report-option").hidden = false;
      if (!reportDownload) get("import-status").textContent =
        "Saving replaces the default report. Leave the box unchecked for a temporary import.";
    }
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
    const shouldSave = !get("save-report-option").hidden && get("save-report").checked;
    if (shouldSave) payload.save = true;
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
    status.textContent = "Imported " + report.charges.length + " billing records and " + report.usage.length +
      " usage events." + (shouldSave ? " Saved as the default report." : "");
    get("save-report").checked = false;
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

const routingForm = get("routing-form");
const routingAlias = get("routing-alias");
const routingStatus = get("routing-status");
const routingButton = routingForm.querySelector("button");

async function loadRouters() {
  const response = await fetch("/api/routing");
  if (!response.ok) throw new Error("Could not load model routers.");
  const entries = await response.json();
  if (!entries.length) {
    routingStatus.textContent = "No routers are available to your session.";
    return;
  }
  const routers = new Map(entries.map((entry) => [entry.alias, entry]));
  for (const alias of routers.keys()) routingAlias.add(new Option(alias, alias));
  function showRule() {
    const rule = routers.get(routingAlias.value);
    get("routing-rule").textContent =
      rule.standard + " up to " + rule.threshold + " UTF-8 bytes; " + rule.extended + " above that.";
    routingStatus.textContent = "Previewing does not call a model or reserve budget.";
  }
  routingAlias.addEventListener("change", showRule);
  routingButton.disabled = false;
  showRule();
}

loadRouters().catch(() => { routingStatus.textContent = "Could not load model routers."; });

routingForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  routingButton.disabled = true;
  routingAlias.disabled = true;
  routingStatus.textContent = "Checking routing decision…";
  try {
    const response = await fetch("/api/routing/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: routingAlias.value, prompt: get("routing-prompt").value }),
    });
    if (!response.ok) throw new Error("Preview failed (HTTP " + response.status + ").");
    const result = await response.json();
    routingStatus.textContent = result.model + " selected · " + result.tier +
      " tier · " + result.prompt_bytes + " UTF-8 bytes · " +
      result.allowance_micros.toLocaleString() + " billing-currency micros reserved for a live call.";
  } catch (error) {
    routingStatus.textContent = error.message;
  } finally {
    routingButton.disabled = false;
    routingAlias.disabled = false;
  }
});


const registryKey = "aifinops-registry-v1";
let registry = { agents: [], tools: [] };
try {
  const stored = JSON.parse(localStorage.getItem(registryKey));
  if (Array.isArray(stored?.agents) && Array.isArray(stored.tools)) registry = stored;
} catch {
  get("agent-status").textContent = "The saved registry could not be read.";
}

function saveRegistry(next, status, message) {
  try {
    localStorage.setItem(registryKey, JSON.stringify(next));
  } catch {
    status.textContent = "Changes could not be saved in this browser.";
    return;
  }
  registry = next;
  renderRegistry();
  status.textContent = message;
}

function renderRegistry() {
  const agents = get("agent-list");
  const tools = get("tool-list");
  const agentPicker = get("policy-agent");
  const toolPicker = get("policy-tool");
  get("policy-status").textContent = "";
  agents.replaceChildren();
  tools.replaceChildren();
  agentPicker.replaceChildren(new Option("Choose an agent", ""));
  toolPicker.replaceChildren(new Option("Choose a tool", ""));

  for (const tool of registry.tools) {
    tools.append(details(tool.name, tool.server, [
      "Assigned agents: " + registry.agents.filter((agent) => agent.tools.includes(tool.id)).length,
    ]));
    toolPicker.add(new Option(tool.name + " · " + tool.server, tool.id));
  }
  for (const agent of registry.agents) {
    agentPicker.add(new Option(agent.name, agent.id));
    const entry = details(agent.name, agent.active ? "Active" : "Paused", [
      "Owner: " + agent.owner,
      "Version: " + agent.version,
      "Allowed tools: " + agent.tools.length,
    ]);
    const bindings = element("fieldset", "", "binding-list");
    bindings.append(element("legend", "Tool allowlist"));
    if (!registry.tools.length) bindings.append(element("p", "Register a tool to configure access."));
    for (const tool of registry.tools) {
      const label = element("label", "");
      const input = element("input", "");
      input.type = "checkbox";
      input.value = tool.id;
      input.checked = agent.tools.includes(tool.id);
      label.append(input, document.createTextNode(tool.name + " · " + tool.server));
      bindings.append(label);
    }
    function updateAgent(change, message) {
      saveRegistry({
        ...registry, agents: registry.agents.map((row) => row.id === agent.id ? { ...row, ...change } : row),
      }, get("agent-status"), message);
      const index = registry.agents.findIndex((row) => row.id === agent.id);
      const updated = agents.children[index];
      if (updated) {
        updated.open = true;
        updated.querySelector("summary").focus();
      }
    }
    const save = element("button", "Save allowlist");
    save.disabled = !registry.tools.length;
    save.onclick = () => updateAgent({
      tools: [...bindings.querySelectorAll("input:checked")].map((input) => input.value),
    }, "Allowlist saved.");
    const toggle = element("button", agent.active ? "Pause agent" : "Activate agent");
    toggle.onclick = () => updateAgent({ active: !agent.active }, agent.active ? "Agent paused." : "Agent activated.");
    entry.append(bindings, save, document.createTextNode(" "), toggle);
    agents.append(entry);
  }
  if (!registry.agents.length) agents.append(element("p", "No agents registered."));
  if (!registry.tools.length) tools.append(element("p", "No tools registered."));
  get("policy-form").querySelector("button").disabled = !registry.agents.length || !registry.tools.length;
}

function register(kind, form, status) {
  const fields = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]));
  if (Object.values(fields).some((value) => !value)) {
    status.textContent = "Complete all fields.";
    return;
  }
  const nameUsed = registry[kind].some((record) =>
    record.name.toLowerCase() === fields.name.toLowerCase() && record.server === fields.server
  );
  if (nameUsed) {
    status.textContent = "That name is already registered.";
    return;
  }
  const record = { ...fields, id: crypto.randomUUID() };
  if (kind === "agents") Object.assign(record, { active: true, tools: [] });
  const next = { ...registry, [kind]: [...registry[kind], record] };
  saveRegistry(next, status, fields.name + " registered.");
  if (registry === next) form.reset();
}

for (const [formName, kind] of [["agent", "agents"], ["tool", "tools"]]) {
  const form = get(formName + "-form");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    register(kind, form, get(formName + "-status"));
  });
}

get("policy-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const agent = registry.agents.find((row) => row.id === get("policy-agent").value);
  const tool = get("policy-tool").value;
  if (!agent || !tool) return;
  get("policy-status").textContent = !agent.active
    ? "Denied. The agent is paused."
    : agent.tools.includes(tool) ? "Allowed by this agent’s tool policy." : "Denied. The tool is absent from the allowlist.";
});

renderRegistry();

function summarizeSpend(charges, usage, filters) {
  const groups = new Map();
  const daily = new Map();
  const teams = new Map(usage.map((event) => [event.event_id, event.team]));
  const total = { billed: 0, allocated: 0, unallocated: 0, count: 0 };
  function add(key, label, billed, unallocated) {
    if (!groups.has(key)) groups.set(key, { label, billed: 0, allocated: 0, unallocated: 0 });
    const row = groups.get(key);
    row.billed += billed;
    row.allocated += billed - unallocated;
    row.unallocated += unallocated;
  }

  for (const charge of charges) {
    if (charge.currency !== filters.currency ||
        (filters.provider && charge.provider !== filters.provider) ||
        (filters.from && charge.date < filters.from) ||
        (filters.to && charge.date > filters.to)) continue;
    const billed = charge.billed_micros;
    const residual = charge.unallocated_micros;
    total.count++;
    total.billed += billed;
    total.allocated += billed - residual;
    total.unallocated += residual;
    daily.set(charge.date, (daily.get(charge.date) ?? 0) + billed);
    if (filters.group === "team") {
      for (const allocation of charge.allocations) {
        const team = teams.get(allocation.event_id);
        const label = team ?? "Unknown team";
        add(JSON.stringify(["team", team]), label, allocation.allocated_micros, 0);
      }
      if (residual || !charge.allocations.length) add("unallocated", "Unassigned billing", residual, residual);
    } else {
      const group = charge[filters.group];
      const name = providerNames[charge.provider] ?? charge.provider;
      const label = filters.group === "provider" ? name : name + " · " + group;
      add(JSON.stringify([charge.provider, group]), label, billed, residual);
    }
  }
  return {
    total, daily: [...daily].sort(([left], [right]) => left.localeCompare(right)),
    rows: [...groups.values()].sort((left, right) => right.billed - left.billed || left.label.localeCompare(right.label)),
  };
}

function renderSpendExplorer(report) {
  const currency = get("spend-currency");
  const provider = get("spend-provider");
  const from = get("spend-from");
  const to = get("spend-to");
  const group = get("spend-group");
  const summary = get("spend-summary");
  const trend = get("spend-trend");
  const table = get("spend-table");
  const exportButton = get("spend-export");
  const distinct = (key) => [...new Set(report.charges.map((charge) => charge[key]))].sort();
  currency.replaceChildren(...distinct("currency").map((code) => new Option(code, code)));
  provider.replaceChildren(new Option("All providers", ""), ...distinct("provider").map((name) =>
    new Option(providerNames[name] ?? name, name)));
  const dates = distinct("date");
  from.value = dates[0] ?? "";
  to.value = dates.at(-1) ?? "";

  function update() {
    const filters = { currency: currency.value, provider: provider.value, from: from.value, to: to.value, group: group.value };
    trend.replaceChildren();
    get("spend-rows").replaceChildren();
    table.hidden = true;
    exportButton.disabled = true;
    if (filters.from && filters.to && filters.from > filters.to) {
      summary.textContent = "The start date must be on or before the end date.";
      return;
    }
    const { total, daily, rows } = summarizeSpend(report.charges, report.usage, filters);
    if (!total.count) {
      summary.textContent = "No billing charges match these filters.";
      return;
    }
    const format = (amount) => money(amount, filters.currency);
    summary.textContent = format(total.billed) + " billed · " + format(total.allocated) +
      " allocated · " + format(total.unallocated) + " unallocated · " + total.count + " charges";
    const peak = daily.reduce((max, [, amount]) => Math.max(max, Math.abs(amount)), 0);
    for (const [day, amount] of daily) {
      const row = element("div", "", "trend-row");
      const track = element("div", "", "trend-track");
      track.setAttribute("aria-hidden", "true");
      const bar = element("div", "", amount < 0 ? "trend-credit" : "trend-cost");
      bar.style.width = peak ? (Math.abs(amount) / peak * 100) + "%" : "0%";
      track.append(bar);
      row.append(element("time", day), track, element("span", format(amount)));
      trend.append(row);
    }
    const dimension = group.selectedOptions[0].textContent;
    get("spend-dimension").textContent = dimension;
    for (const item of rows) {
      const row = element("tr", "");
      const heading = element("th", item.label);
      heading.scope = "row";
      row.append(heading, ...["billed", "allocated", "unallocated"].map((field) => element("td", format(item[field]))));
      get("spend-rows").append(row);
    }
    table.hidden = false;
    exportButton.disabled = false;
    exportButton.onclick = () => {
      function quote(value) {
        const text = String(value);
        const safe = typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
        return '"' + safe.replaceAll('"', '""') + '"';
      }
      const records = [
        ["dimension", "group", "currency", "from", "through", "provider_filter", "billed_micros", "allocated_micros", "unallocated_micros"],
        ...rows.map((row) => [dimension, row.label, filters.currency, filters.from, filters.to, filters.provider,
          row.billed, row.allocated, row.unallocated]),
      ];
      const url = URL.createObjectURL(new Blob([records.map((row) => row.map(quote).join(",")).join("\r\n")], { type: "text/csv" }));
      const link = element("a", "");
      link.href = url;
      link.download = "compass-spend.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
  }
  for (const control of [currency, provider, from, to, group]) control.onchange = update;
  update();
}

const connectionForm = get("connections-form");
const connectionOptions = get("connection-options");
const connectionStatus = get("connection-status");
const connectionButton = connectionForm.querySelector("button");
const yesterday = new Date(Date.now() - 86400000);
get("connection-to").value = yesterday.toISOString().slice(0, 10);
get("connection-from").value = new Date(yesterday.getTime() - 6 * 86400000).toISOString().slice(0, 10);

function loadConnections() {
  return fetch("/api/connections")
    .then((response) => {
      if (!response.ok) throw new Error("Connection status is unavailable.");
      return response.json();
    })
    .then(({ enabled, key_setup, providers }) => {
      get("connection-setup").hidden = !key_setup;
      const checked = new Set([...connectionOptions.querySelectorAll("input:checked")].map((input) => input.value));
      connectionOptions.replaceChildren(element("legend", "Providers"));
      for (const source of providers) {
        const label = element("label", "");
        const input = element("input", "");
        input.type = "checkbox";
        input.value = source.id;
        input.checked = checked.has(source.id);
        input.disabled = !enabled || !source.configured;
        label.append(input, document.createTextNode(source.name +
          (source.configured ? " · configured" : " · set " + source.setting)));
        connectionOptions.append(label);
      }
      connectionButton.disabled = !enabled || !providers.some((source) => source.configured);
      connectionStatus.textContent = enabled
        ? "Choose configured providers and a range of up to 31 days."
        : "Start the server with --enable-connections to sync provider billing.";
    })
    .catch((error) => { connectionStatus.textContent = error.message; });

}
loadConnections();

connectionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const providers = [...connectionOptions.querySelectorAll("input:checked")].map((input) => input.value);
  if (!providers.length) {
    connectionStatus.textContent = "Select at least one configured provider.";
    return;
  }
  connectionButton.disabled = true;
  connectionStatus.textContent = "Fetching provider billing…";
  try {
    const response = await fetch("/api/connections/sync", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providers, from: get("connection-from").value, through: get("connection-to").value }),
    });
    const report = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(report.error || "Billing sync failed (HTTP " + response.status + ").");
    render(report);
    if (reportDownload) URL.revokeObjectURL(reportDownload);
    reportDownload = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    get("export").href = reportDownload;
    get("report").hidden = false;
    get("status").hidden = true;
    connectionStatus.textContent = "Loaded " + report.charges.length + " billing groups. Open Spend Explorer to review.";
  } catch (error) {
    connectionStatus.textContent = error.message;
  } finally {
    connectionButton.disabled = false;
  }
});


const providerSetup = {
  openai: {
    url: "https://platform.openai.com/settings/organization/admin-keys",
    steps: ["Sign in as an OpenAI organization owner.", "Open the organization’s Admin keys page and create an admin API key.",
      "Use a key authorized to read organization costs. Paste it below to check access."],
  },
  anthropic: {
    url: "https://console.anthropic.com/settings/admin-keys",
    steps: ["Sign in with an Anthropic organization admin account.", "Create an admin API key in organization settings.",
      "Paste it below to check access to the organization cost report."],
  },
  cursor: {
    url: "https://cursor.com/dashboard",
    steps: ["Sign in as a Cursor team admin.", "Create a team Admin API key in the dashboard.",
      "Paste it below to check access to chargeable usage events."],
  },
};
const setupProvider = get("setup-provider");
const keyForm = get("connection-key-form");
const keyInput = get("connection-key");
const setupStatus = get("setup-status");

function showSetup() {
  const setup = providerSetup[setupProvider.value];
  get("setup-console").href = setup.url;
  get("setup-steps").replaceChildren(...setup.steps.map((step) => element("li", step)));
  keyInput.value = "";
  setupStatus.textContent = "";
}
setupProvider.onchange = showSetup;
showSetup();

keyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = keyForm.querySelector("button");
  button.disabled = true;
  setupProvider.disabled = true;
  setupStatus.textContent = "Checking billing access…";
  try {
    const body = JSON.stringify({ provider: setupProvider.value, key: keyInput.value.trim() });
    keyInput.value = "";
    const response = await fetch("/api/connections/key", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Key validation failed (HTTP " + response.status + ").");
    await loadConnections();
    const checkbox = [...connectionOptions.querySelectorAll("input")].find((input) => input.value === setupProvider.value);
    if (checkbox) checkbox.checked = true;
    setupStatus.textContent = "Billing access validated. Choose a date range and sync.";
  } catch (error) {
    setupStatus.textContent = error.message;
  } finally {
    button.disabled = false;
    setupProvider.disabled = false;
  }
});

const optimizerForm = get("optimizer-form");
optimizerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = get("optimizer-status");
  const results = get("optimizer-results");
  const button = optimizerForm.querySelector("button");
  button.disabled = true;
  results.replaceChildren();
  status.textContent = "Comparing evaluation results…";
  try {
    const file = get("optimizer-file").files[0];
    if (file && file.size > 2 * 1024 * 1024) throw new Error("Choose an evaluation file under 2 MiB.");
    const input = file
      ? JSON.parse(await file.text())
      : await fetch("/sample-evaluation.json").then((response) => response.json());
    const body = JSON.stringify({
      currency: input.currency,
      runs: input.runs,
      quality_floor: Number(get("optimizer-floor").value),
    });
    const response = await fetch("/api/optimizer", {
      method: "POST", headers: { "Content-Type": "application/json" }, body,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Comparison failed.");
    status.textContent = result.recommendation
      ? "Recommended: " + result.recommendation + " at a " + result.quality_floor + "% quality floor."
      : "No comparable variant meets the quality floor.";
    const labels = { baseline: "Baseline", model: "Model swap", prompt: "Prompt and context",
      tools: "Tool trimming", hybrid: "Hybrid agent" };
    const eligibility = { eligible: "Meets floor", below_floor: "Below floor", different_cases: "Different case set" };
    for (const row of result.variants) {
      const lines = [labels[row.strategy], row.cases + " cases · " + row.mean_quality.toFixed(1) + "% mean quality",
        "Total cost: " + money(row.cost_micros, result.currency)];
      if (row.savings_micros !== null) lines.push("Savings against baseline: " + money(row.savings_micros, result.currency));
      const card = details(row.variant, eligibility[row.status], lines);
      card.open = row.variant === result.recommendation;
      results.append(card);
    }
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
