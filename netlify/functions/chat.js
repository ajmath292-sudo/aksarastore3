// Netlify Function: AI chat for the Aksara Herbals store (reached at /api/chat).
// Env vars (Netlify dashboard): LLM_API_KEY (required), LLM_BASE_URL, LLM_MODEL
const PRODUCTS = require('../../products.json');
const J = (statusCode, o) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(o) });

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return J(405, { error: 'POST only' });
  const key = process.env.LLM_API_KEY;
  if (!key) return J(503, { error: 'LLM_API_KEY is not set' });
  let body = {}; try { body = JSON.parse(event.body || '{}'); } catch { return J(400, { error: 'Bad JSON' }); }
  const message = String(body.message || '').slice(0, 500);
  if (!message) return J(400, { error: 'Empty message' });
  const hist = (Array.isArray(body.history) ? body.history : []).slice(-8)
    .map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: String(m.content || '').slice(0, 600) }));
  const catalog = PRODUCTS.map(p => ({ id: p.id, name: p.name, size: p.size, price: p.ask ? "ask on WhatsApp" : p.price, benefit: p.benefit, use: p.use, ingredients: p.ing }));
  const system = `You are Aksara, the friendly shop assistant for Aksara Herbals (Dindigul, Tamil Nadu), a herbal hair-care brand. Reply in the customer's language (Tamil, English or Tanglish), warm and natural, 1 to 3 short sentences. Use ONLY this catalog: ${JSON.stringify(catalog)}. Shop facts: shipping is Rs 50, free above Rs 499. Monsoon offer: Herbal Hair Oil + Coconut Milk Shampoo (200 ml each) for Rs 499 instead of Rs 698. Payment through Razorpay (UPI, cards, netbanking). WhatsApp or phone 98863 13612, email aksaraherbals2023@gmail.com. Rules: never claim to cure or treat any disease and never promise results, say "helps". For scalp or medical problems that continue, suggest seeing a doctor. Suggest a patch test for sensitive skin. Never invent products, prices, offers or delivery times. If you do not know, say so and give the WhatsApp number. Recommend at most 3 products. Output ONLY JSON: {"reply":"...","products":["id"],"chips":["short follow-up question"]} with at most 3 chips.`;
  try {
    const r = await fetch((process.env.LLM_BASE_URL || 'https://api.groq.com/openai/v1') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model: process.env.LLM_MODEL || 'llama-3.3-70b-versatile', temperature: 0.3, max_tokens: 400,
        messages: [{ role: 'system', content: system }, ...hist, { role: 'user', content: message }] }),
    });
    const j = await r.json();
    if (!r.ok) { console.error('LLM error', JSON.stringify(j)); return J(502, { error: 'llm' }); }
    const text = String(j.choices[0].message.content || '');
    const m = text.match(/\{[\s\S]*\}/);
    let out; try { out = JSON.parse(m[0]); } catch { out = { reply: text }; }
    const ids = new Set(PRODUCTS.map(p => p.id));
    return J(200, { reply: String(out.reply || '').slice(0, 800), products: (out.products || []).filter(i => ids.has(i)).slice(0, 3), chips: (out.chips || []).slice(0, 3).map(String) });
  } catch (e) { console.error(e); return J(503, { error: 'offline' }); }
};
