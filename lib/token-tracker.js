// lib/token-tracker.js — Token-based context window monitoring
// Replaces message-count thresholds with token pressure estimates.
// Uses char/4 heuristic (no external deps). This is a pressure gauge, not a billing meter.

// Context windows per provider (tokens)
const CONTEXT_WINDOWS = {
  anthropic: 1_000_000,
  openai: 128_000,
  gemini: 1_000_000,
  xai: 500_000,
};
const DEFAULT_CONTEXT_WINDOW = 200_000;
const RESERVED_OUTPUT_TOKENS = 4096;

/**
 * Get context window size for a provider.
 */
function getContextWindow(provider) {
  if (Number.isFinite(provider?.contextWindow) && provider.contextWindow >= 4096) return provider.contextWindow;
  return CONTEXT_WINDOWS[provider] || DEFAULT_CONTEXT_WINDOW;
}

/**
 * The window of the person's chat model.
 */
function chatWindow() {
  return roleWindow("chat");
}

/**
 * The window of the model chosen for a role in Settings ("chat", "background").
 */
function roleWindow(role) {
  const settings = require("./context").activeUserStore?.profile?.settings || {};
  const caps = settings.model_config?.roles?.[role]?.capabilities;
  return getContextWindow(caps?.contextWindow ? caps : settings.llm_provider);
}

const SUMMARISE_THRESHOLD = 0.75;       // 75%: vectorise and remove older history
// The conversation itself is held to a size whatever the model's window. A
// message after a pause of more than a few minutes sends everything again at
// full price (the provider's cache has lapsed), and with a window of a million
// tokens nothing was ever folded: a long thread cost about $1 a message on
// Opus. Past the ceiling the oldest part is folded into the thread's note of
// what came earlier (lib/conversation.js), down to the floor in one go, so
// folds, each one more full-price send, stay rare. Estimated tokens, at
// four characters each, which reads low: a main chat estimated at 37,000
// was some 64,000 tokens as sent, read on every step of every reply. The
// note of what came earlier keeps its specifics.
const HISTORY_CEILING = 28000;
const HISTORY_FLOOR = 14000;
// A picture as models read one, shrunk to about a megapixel: some 1,600 tokens
// (Anthropic counts width x height / 750, after shrinking to that size).
const PICTURE_TOKENS = 1600;

// ============================================================================
// TOKEN ESTIMATION
// ============================================================================

/**
 * Estimate tokens for a string using char/4 heuristic.
 * Fast, zero-dependency, good enough for context pressure monitoring.
 */
function estimateStringTokens(str) {
  if (!str) return 0;
  return Math.ceil(str.length / 4);
}

/**
 * Estimate tokens for a message content block.
 * Handles text strings, arrays with base64 images/PDFs, and tool_result blocks.
 */
function estimateContentTokens(content) {
  if (!content) return 0;

  // Plain text string
  if (typeof content === "string") {
    return estimateStringTokens(content);
  }

  // Array of content blocks (e.g. tool results with images)
  if (Array.isArray(content)) {
    let total = 0;
    for (const block of content) {
      if (block.type === "provider_state") {
        total += estimateStringTokens(JSON.stringify(block.value || block.geminiPart || {}));
      } else if (block.type === "text") {
        total += estimateStringTokens(block.text);
      } else if (block.type === "image") {
        // A picture costs what its pixels do, at the size models shrink it to
        // (lib/model-images.js fitImages), never its file's length: counted
        // as text, nine photos read as four times the context window, and
        // the whole conversation was condensed to make room for them.
        total += PICTURE_TOKENS;
      } else if (block.type === "document") {
        const b64Len = block.source?.data?.length || 0;
        total += Math.ceil(b64Len / 4);
      } else if (block.type === "tool_use") {
        total += estimateStringTokens(block.name || "");
        total += estimateStringTokens(JSON.stringify(block.input || {}));
      } else if (block.type === "tool_result") {
        total += estimateContentTokens(block.content);
      } else {
        // Fallback: stringify the whole thing
        total += estimateStringTokens(JSON.stringify(block));
      }
    }
    return total;
  }

  // Object (shouldn't happen often, but just in case)
  return estimateStringTokens(JSON.stringify(content));
}

/**
 * Estimate tokens for a single conversation message.
 */
function estimateMessageTokens(msg) {
  if (!msg) return 0;
  // Role overhead (~4 tokens for role marker)
  let tokens = 4;
  tokens += estimateContentTokens(msg.content);
  return tokens;
}

/**
 * Estimate tokens for the system prompt string.
 */
function estimateSystemPromptTokens(systemPrompt) {
  if (!systemPrompt) return 0;
  // System can be a string or an array of {type:"text", text} blocks (prompt caching)
  const text = Array.isArray(systemPrompt) ? systemPrompt.map(b => b?.text || "").join("") : systemPrompt;
  // System prompt has some overhead (~10 tokens for framing)
  return 10 + estimateStringTokens(text);
}

/**
 * Estimate tokens for the tool definitions array.
 * This varies per call thanks to Haiku routing and on-demand tool loading.
 */
function estimateToolTokens(tools) {
  if (!tools || tools.length === 0) return 0;
  let total = 0;
  for (const tool of tools) {
    // Each tool: name + description + JSON schema
    total += estimateStringTokens(tool.name || "");
    total += estimateStringTokens(tool.description || "");
    total += estimateStringTokens(JSON.stringify(tool.input_schema || {}));
    // Per-tool overhead (~20 tokens for framing/formatting)
    total += 20;
  }
  return total;
}

// ============================================================================
// CONTEXT ESTIMATION
// ============================================================================

/**
 * Estimate total context tokens before an API call.
 * @param {Array} conversation - The messages array to send
 * @param {string} systemPrompt - The system prompt string
 * @param {Array} tools - The tools array (may be empty for light/quick mode)
 * @param {string} [provider] - LLM provider name (determines context window size)
 * @returns {Object} { total, breakdown, fillRate, level }
 */
function estimateContextTokens(conversation, systemPrompt, tools, provider) {
  const contextWindow = getContextWindow(provider);
  const available = contextWindow - RESERVED_OUTPUT_TOKENS;
  const systemTokens = estimateSystemPromptTokens(systemPrompt);
  const toolTokens = estimateToolTokens(tools);

  let messageTokens = 0;
  for (const msg of conversation) {
    messageTokens += estimateMessageTokens(msg);
  }

  const total = systemTokens + toolTokens + messageTokens + RESERVED_OUTPUT_TOKENS;
  const fillRate = total / contextWindow;

  const level = fillRate >= SUMMARISE_THRESHOLD ? "summarising" : "healthy";

  return {
    total,
    available,
    window: contextWindow,
    fillRate,
    level,
    breakdown: {
      system: systemTokens,
      tools: toolTokens,
      messages: messageTokens,
      reserved: RESERVED_OUTPUT_TOKENS,
    },
    messageCount: conversation.length,
  };
}

/**
 * Log the current context fill rate.
 */
function logContextUsage(estimate) {
  const pct = (estimate.fillRate * 100).toFixed(1);
  const totalK = Math.round(estimate.total / 1000);
  const windowK = Math.round(estimate.window / 1000);
  const b = estimate.breakdown;
  const label = estimate.level === "healthy" ? "healthy" : "vectorising history";
  console.log(`[TokenTracker] ${pct}% (${totalK}K/${windowK}K) ${estimate.messageCount} msgs — ${label} [sys:${Math.round(b.system/1000)}K tools:${Math.round(b.tools/1000)}K msgs:${Math.round(b.messages/1000)}K]`);
}

// ============================================================================
// THRESHOLD CHECKS (used by agent loop)
// ============================================================================

/**
 * Check if conversation summarisation should be triggered.
 */
function shouldSummarise(estimate) {
  return estimate.fillRate >= SUMMARISE_THRESHOLD || (estimate.breakdown?.messages || 0) > HISTORY_CEILING;
}
// Whether the history must fold before the next call because the model's
// window has little room left. Past the ceiling alone it is a matter of cost,
// and a reply never waits on that (lib/conversation.js prepareFold).
function mustFoldNow(estimate) {
  return estimate.fillRate >= SUMMARISE_THRESHOLD;
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  estimateContextTokens,
  estimateMessageTokens,
  estimateToolTokens,
  estimateSystemPromptTokens,
  logContextUsage,
  shouldSummarise,
  mustFoldNow,
  getContextWindow,
  chatWindow,
  roleWindow,
  HISTORY_CEILING,
  HISTORY_FLOOR,
};
