// Public descriptions of effective models. Never return credentials or full provider URLs.
const policy = require("./model-policy");
const HERE = "On the computer running Closedhand";
function location(model, baseUrl) {
  let host;
  try { host = new URL(baseUrl).hostname; } catch { return "Provider not recorded"; }
  if (["localhost", "127.0.0.1", "[::1]", "host.docker.internal"].includes(host)) return HERE;
  return ({ "api.x.ai": "xAI", "api.deepinfra.com": "DeepInfra", "api.deepseek.com": "DeepSeek",
    "api.anthropic.com": "Anthropic", "api.openai.com": "OpenAI", "openrouter.ai": "OpenRouter",
    "generativelanguage.googleapis.com": "Google Gemini", "api.groq.com": "Groq", "api.mistral.ai": "Mistral", "api.moonshot.ai": "Moonshot" })[host] || host;
}
function modelSummary(settings, read = key => process.env[key], local = false) {
  const runtime = read;
  read = key => runtime(key) || (local ? settings.self_host_config?.[key] : undefined);
  const config = settings.model_config;
  const rows = [];
  const add = (label, model, baseUrl) => rows.push({ label, model: model || "Not enabled", provider: model ? location(model, baseUrl) : "" });
  const configured = (label, role) => {
    const pick = policy.getRole(settings, role);
    if (pick?.provider === "here") return rows.push({ label, model: pick.model, provider: HERE });
    add(label, pick?.model, pick?.baseUrl);
  };
  // Pictures with no image model chosen, and every picture indexed, are
  // described by the VLM (lib/local-models.js).
  const vlm = () => rows.push({ label: "Images", model: "Florence-2", provider: HERE });
  configured("Chat model", "chat");
  configured("Support model", "background");
  if (config?.roles?.vision) configured("Images", "vision"); else vlm();
  // Recall and its ranking run on the computer running Closedhand (lib/local-models.js).
  rows.push({ label: "Recall", model: read("LOCAL_EMBED_MODEL_ID") || "EmbeddingGemma 2", provider: HERE });
  rows.push({ label: "Search ranking", model: read("LOCAL_RERANK_MODEL_ID") || "Jina Reranker v1 Turbo", provider: HERE });
  rows.push(imageGeneration(settings, local));
  return rows;
}

// What makes a new picture, chosen as picture() in lib/image-generation.js
// chooses: the person's own provider once they said yes to it, then this
// computer's models (downloaded the first time a picture is asked for), then
// the subscription's in the TEE. Without the row, the image and video model
// above read as the one making pictures.
const ON_COMPUTER = "Z-Image Turbo and FLUX.2 Klein";
function imageGeneration(settings, local) {
  const row = (model, provider) => ({ label: "Image generation", model, provider });
  const spec = require("./image-providers").forSettings(settings);
  if (spec && settings.images_from_provider === true) return row(spec.model, spec.name);
  const status = (local ? settings.self_host_config?.LOCAL_MODELS_STATUS : null)?.images || {};
  if (status.state === "ready") return row(ON_COMPUTER, HERE);
  if (status.state === "downloading") return row(ON_COMPUTER, `Downloading to the computer running Closedhand: ${Number(status.pct) || 0}%`);
  if (status.eligible === true) return row(ON_COMPUTER, `${HERE}, downloaded the first time you ask for a picture`);
  if (require("./included-ai").live(settings)) return row("FLUX.2 Klein", "In a TEE");
  return row("Not enabled", "");
}
module.exports = { modelSummary };
