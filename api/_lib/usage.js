// api/_lib/usage.js
// Records AI provider usage per day so the cost of a check can be measured.
// Redis hash usage:YYYY-MM-DD, fields "<provider>:calls|in|out|search", kept 120 days.
// Fire-and-forget: a failure here never affects a check.

const PROVIDER = {
  'api.openai.com': 'openai', 'api.anthropic.com': 'anthropic', 'generativelanguage.googleapis.com': 'gemini',
  'api.x.ai': 'xai', 'api.perplexity.ai': 'perplexity',
};

function counts(host, body) {
  const b = body || {};
  if (host === 'generativelanguage.googleapis.com') {
    const u = b.usageMetadata || {};
    return { in: u.promptTokenCount || 0, out: (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0), search: (b.candidates?.[0]?.groundingMetadata?.webSearchQueries || []).length };
  }
  const u = b.usage || {};
  const search = u.server_tool_use?.web_search_requests
    || (Array.isArray(b.output) ? b.output.filter(o => /web_search/.test(o?.type || '')).length : 0);
  return { in: u.input_tokens || u.prompt_tokens || 0, out: u.output_tokens || u.completion_tokens || 0, search: search || 0 };
}

function record(host, body) {
  try {
    const p = PROVIDER[host];
    if (!p || !process.env.UPSTASH_REDIS_REST_URL) return;
    const c = counts(host, body);
    const key = `usage:${new Date().toISOString().slice(0, 10)}`;
    const cmds = [['HINCRBY', key, `${p}:calls`, 1], ['HINCRBY', key, `${p}:in`, c.in], ['HINCRBY', key, `${p}:out`, c.out], ['HINCRBY', key, `${p}:search`, c.search], ['EXPIRE', key, 120 * 86400]];
    fetch(process.env.UPSTASH_REDIS_REST_URL.replace(/\/$/, '') + '/pipeline', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmds),
    }).catch(() => {});
  } catch { /* never throw */ }
}

module.exports = { record, counts };
