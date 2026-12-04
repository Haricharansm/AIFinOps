const providers = {
  azure: {name:"Microsoft Azure", service:"Azure OpenAI", logo:"◢", color:"#0866c8", bg:"#e5f2ff", description:"Connect a model deployment in your Azure OpenAI resource.", fields:[["resource","Resource name","my-azure-resource"],["model","Deployment name","my-model-deployment"]], credential:"Azure OpenAI API key"},
  aws: {name:"Amazon Web Services", service:"Amazon Bedrock", logo:"aws", color:"#965004", bg:"#fff0da", description:"Run foundation models through Amazon Bedrock Converse.", fields:[["region","AWS region","us-east-1"],["model","Model or inference profile ID","Enter your Bedrock model ID"]], credential:"Bedrock API key", metered:true},
  gcp: {name:"Google Cloud", service:"Vertex AI", logo:"G", color:"#245fc8", bg:"#e9f1ff", description:"Connect a Gemini model in a Google Cloud project.", fields:[["project","Google Cloud project ID","my-project"],["region","Vertex AI location","global"],["model","Gemini model ID","Enter your Gemini model ID"]], credential:"Google OAuth access token", metered:true},
  anthropic: {name:"Anthropic", service:"Claude API", logo:"A", color:"#923e29", bg:"#fbe9e0", description:"Run Claude models using your Anthropic API account.", fields:[["model","Claude model ID","Enter your Claude model ID"]], credential:"Anthropic API key"},
  openai: {name:"OpenAI", service:"OpenAI API", logo:"◎", color:"#11644e", bg:"#e0f4ee", description:"Run models directly through the OpenAI Responses API.", fields:[["model","OpenAI model ID","Enter your OpenAI model ID"]], credential:"OpenAI API key"}
};
const sections = {overview:"Overview",providers:"Providers",playground:"Playground",activity:"Activity",guide:"Connection guide"};
let connections = {};
let activity = [];
let currentProvider;
let days = 7;
const main = document.querySelector("#main");
const dialog = document.querySelector("#connection");
const form = document.querySelector("#connect-form");

function logo(id) {
  const p = providers[id];
  return `<span aria-hidden="true" class="provider-logo ${id}" style="--logo-bg:${p.bg};--logo-ink:${p.color}">${p.logo}</span>`;
}
function badge(id) {
  return connections[id] ? '<span class="badge live"><i></i> Connected</span>' : '<span class="badge">Available</span>';
}
function pageHead(title, description, action="") {
  return `<div class="page-head"><div><h1>${title}</h1><p>${description}</p></div>${action}</div>`;
}
function stat(label, value, note, icon) {
  return `<article class="stat"><div class="stat-top">${label}<span class="metric-icon" aria-hidden="true">${icon}</span></div><div class="metric">${value}</div><div class="metric-note">${note}</div></article>`;
}
function overview() {
  return `<section class="hero"><div class="hero-copy"><h1>AI control plane</h1><p>Connect your model providers and test inference from one workspace.</p>
  <div class="actions"><a href="#providers" class="button primary">Connect a provider</a><a href="#playground" class="button subtle">Open playground</a></div></div><div class="hero-art" aria-hidden="true"><span>◈</span></div></section>
  <div class="section-head"><h2>Workspace overview</h2><span class="badge">Sample telemetry</span></div>
  <section class="stats" aria-label="Workspace metrics">
  ${stat("Model requests",days===7?"24,892":"103,144",'<em>↑ 14.2%</em> vs. prior period','≋')}
  ${stat("Connected providers",`${Object.keys(connections).length} / 5`,"Live session connections","◇")}
  ${stat("Estimated spend",days===7?"$184.62":"$753.18","Sample inference cost","$")}
  ${stat("Success rate",days===7?"99.4%":"99.2%",'<em>↑ 0.6 pts</em> vs. prior period','✓')}
  </section><div class="bottom-grid">
  <section class="card"><div class="card-head"><div><h2>Request volume</h2><div class="chart-label">Sample requests across providers</div></div><select id="range" aria-label="Request volume date range"><option value="7" ${days===7?"selected":""}>7 days</option><option value="30" ${days===30?"selected":""}>30 days</option></select></div><canvas class="chart" role="img" aria-label="Sample request volume trends upward over the selected period"></canvas></section>
  <section class="card"><div class="card-head"><h2>Providers</h2><a class="button" href="#providers">Manage</a></div><div class="provider-list">${Object.keys(providers).map(id=>`<div class="provider-row">${logo(id)}<div class="provider-name"><strong>${providers[id].name}</strong><small>${providers[id].service}</small></div>${badge(id)}</div>`).join("")}</div></section></div>`;
}
function providerPage() {
  return pageHead("Providers","Connect the cloud and model accounts your workspace uses.",'<a class="button" href="#guide">Connection guide</a>') +
    `<section class="provider-grid">${Object.entries(providers).map(([id,p])=>`<article class="card provider-card"><div class="card-head">${logo(id)}${badge(id)}</div><div><h2>${p.name}</h2><small>${p.service}</small></div><p>${p.description}</p><button class="button ${connections[id]?"":"primary"}" type="button" data-connect="${id}">${connections[id]?"Manage connection":"Connect"}</button></article>`).join("")}</section>`;
}
function playground() {
  const options = Object.keys(connections).map(id=>`<option value="${id}">${providers[id].name}</option>`).join("");
  return pageHead("Playground","Send a prompt to one of your connected models.") + (!options
    ? '<section class="card"><h2>Connect a provider first</h2><p>Once a provider is connected, you can run prompts using the configured model.</p><a class="button primary" href="#providers">View providers</a></section>'
    : `<div class="play-grid"><form class="card" id="run-form"><h2>New request</h2><label for="run-provider">Provider</label><select id="run-provider" name="provider">${options}</select><p><small id="run-model"></small></p><label for="prompt">Prompt</label><textarea id="prompt" name="prompt" required maxlength="4000" placeholder="Enter a prompt"></textarea><p class="form-note">Requests are sent to your provider and may incur charges.</p><button class="button primary">Run prompt</button></form><section class="card"><h2>Model response</h2><div class="result" id="run-result" role="status">Run a prompt to see its response.</div></section></div>`);
}
function activityPage() {
  return pageHead("Activity","Connection events and prompt runs in this browser tab.") +
    '<section class="card"><h2>Recent events</h2>' + (activity.length
      ? activity.map(event=>`<div class="activity-row"><span>${event.title}</span><small>${event.time}</small></div>`).join("")
      : '<p>Connect a provider or run a prompt to see activity here.</p>') + '</section>';
}
function guide() {
  return pageHead("Connection guide","Use a credential scoped to the model and account you want to test.") +
    `<div class="guide">${Object.values(providers).map(p=>`<section class="card"><h2>${p.name}</h2><p>Use a ${p.credential} and provide the ${p.fields.map(f=>f[1].toLowerCase()).join(", ")}.</p><small>${p.metered?"Connection testing sends a short prompt and may incur charges.":"Connection testing checks API access. Run a prompt to verify access to the selected model."}</small></section>`).join("")}
    <section class="card"><h2>Session credentials</h2><p>Credentials stay in server memory and expire after an hour of inactivity or a server restart. Disconnect a provider to remove its credential immediately.</p></section></div>`;
}
const views = {overview,providers:providerPage,playground,activity:activityPage,guide};
let chartResize;
function render() {
  chartResize?.disconnect();
  const route = location.hash.slice(1);
  const page = Object.hasOwn(views, route) ? route : "overview";
  document.querySelector("#breadcrumb").textContent = sections[page];
  document.querySelectorAll("[data-nav]").forEach(a=>{
    a.classList.toggle("active",a.dataset.nav===page);
    if(a.dataset.nav===page) a.setAttribute("aria-current","page");
    else a.removeAttribute("aria-current");
  });
  main.innerHTML = views[page]();
  const canvas=main.querySelector("canvas");
  if(canvas) {
    chartResize=new ResizeObserver(()=>drawChart(canvas));
    chartResize.observe(canvas);
    main.querySelector("#range").onchange=event=>{ days=Number(event.target.value); render(); main.querySelector("#range").focus(); };
  }
  const runForm=main.querySelector("#run-form");
  if(runForm) {
    const label=()=>{main.querySelector("#run-model").textContent=connections[runForm.elements.provider.value];};
    label();
    runForm.elements.provider.onchange=label;
    runForm.onsubmit=run;
  }
}
function drawChart(canvas) {
  const w=canvas.clientWidth,h=canvas.clientHeight,scale=devicePixelRatio;
  canvas.width=w*scale; canvas.height=h*scale;
  const c=canvas.getContext("2d");
  c.scale(scale,scale);
  const x=39,right=w-8,top=12,bottom=h-24;
  if(right<=x) return;
  c.font="12px system-ui, sans-serif";
  c.fillStyle="#647087";
  c.strokeStyle="#e9ebf3";
  for(let i=0;i<5;i++) {
    const y=top+(bottom-top)*i/4;
    c.beginPath(); c.moveTo(x,y); c.lineTo(right,y); c.stroke();
    c.fillText(i===4?"0":`${4-i}k`,3,y+4);
  }
  const values=days===7?[1.1,1.38,1.27,2.04,1.84,2.63,2.38,2.96,2.67,3.47,3.18,3.77,3.64]:[.9,1.21,1.12,1.7,1.8,2.05,1.81,2.62,2.35,2.72,3.39,3.2,3.8];
  const points=values.map((value,i)=>[x+(right-x)*i/(values.length-1),bottom-value*(bottom-top)/4]);
  const line=new Path2D();
  line.moveTo(...points[0]);
  points.slice(1).forEach(([a,b],i)=>{
    const [px,py]=points[i], mid=(px+a)/2;
    line.bezierCurveTo(mid,py,mid,b,a,b);
  });
  const area=new Path2D(line);
  area.lineTo(right,bottom); area.lineTo(x,bottom); area.closePath();
  const fill=c.createLinearGradient(0,top,0,bottom);
  fill.addColorStop(0,"#7657f055"); fill.addColorStop(1,"#7657f009");
  c.fillStyle=fill; c.fill(area);
  c.strokeStyle="#6546e9"; c.lineWidth=2.5; c.stroke(line);
  c.fillStyle="#647087";
  const labels=days===7?["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]:["Day 1","Day 5","Day 10","Day 15","Day 20","Day 25","Day 30"];
  labels.forEach((label,i)=>c.fillText(label,Math.min(right-c.measureText(label).width,x+(right-x)*i/6-8),h-4));
}
async function api(action,body) {
  const response=await fetch(`/api/${action}`,body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{});
  const data=await response.json();
  if(!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function record(title) {
  activity.unshift({title,time:new Date().toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})});
}
function configure(id) {
  currentProvider=id;
  const p=providers[id];
  document.querySelector("#dialog-logo").innerHTML=logo(id);
  document.querySelector("#dialog-title").textContent=p.name;
  document.querySelector("#dialog-copy").textContent=p.description;
  document.querySelector("#fields").innerHTML=p.fields.map(([key,label,placeholder])=>`<label for="field-${key}">${label}</label><input id="field-${key}" name="${key}" placeholder="${placeholder}" maxlength="250" required autocapitalize="none" spellcheck="false">`).join("") +
    `<label for="credential">${p.credential}</label><input id="credential" name="credential" type="password" autocomplete="off" maxlength="8192" required>`;
  form.elements.model.value=connections[id] || "";
  document.querySelector("#connect-note").textContent=p.metered?"Testing sends a short prompt and may incur charges. Credentials expire with the server session.":"Testing checks API access. Credentials expire with the server session.";
  document.querySelector("#connect-error").textContent="";
  document.querySelector("#disconnect").hidden=!connections[id];
  dialog.showModal();
}
function connectionBusy(busy) {
  for (const button of form.querySelectorAll("button")) button.disabled=busy;
  form.querySelector('[type="submit"]').textContent=busy?"Working…":"Test & connect";
}
async function changeConnection(action,values) {
  const id=currentProvider;
  connectionBusy(true);
  document.querySelector("#connect-error").textContent="";
  try {
    const result=await api(action,{...values,provider:id});
    if(action==="connect") connections[id]=result.model;
    else delete connections[id];
    record(`${providers[id].name} ${action==="connect"?"connected":"disconnected"}`);
    dialog.close();
    render();
  } catch(error) {
    document.querySelector("#connect-error").textContent=error.message;
  } finally {
    connectionBusy(false);
  }
}
async function run(event) {
  event.preventDefault();
  const runForm=event.currentTarget;
  const result=main.querySelector("#run-result");
  const submit=runForm.querySelector("button");
  const values=Object.fromEntries(new FormData(runForm));
  result.textContent="Waiting for provider…";
  submit.disabled=true;
  try {
    const output=await api("run",values);
    result.textContent=output.text;
    record(`Prompt completed · ${providers[values.provider].name}`);
  } catch(error) {
    result.textContent=error.message;
    record(`Prompt failed · ${providers[values.provider].name}`);
  } finally {
    submit.disabled=false;
  }
}
main.addEventListener("click",event=>{
  const button=event.target.closest("[data-connect]");
  if(button) configure(button.dataset.connect);
});
form.onsubmit=event=>{event.preventDefault(); changeConnection("connect",Object.fromEntries(new FormData(form)));};
dialog.querySelector(".close").onclick=()=>dialog.close();
dialog.addEventListener("cancel",event=>{if(form.querySelector('[type="submit"]').disabled) event.preventDefault();});
dialog.addEventListener("close",()=>form.reset());
document.querySelector("#disconnect").onclick=()=>changeConnection("disconnect",{});
window.addEventListener("hashchange",render);
render();
api("connections").then(data=>{connections=data.connections;render();}).catch(()=>{});
