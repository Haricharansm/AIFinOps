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
