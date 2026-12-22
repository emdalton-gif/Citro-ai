// api/agency-apply.js
// Founding-partner applications from /agencies. Stores each application in
// Redis (list agency:apps), alerts LEAD_NOTIFY_EMAIL and confirms to the applicant.

require('./_lib/sandbox');
const N = require('./_lib/nurture');

const clean = (v, n = 200) => String(v || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const b = req.body || {};
  if (b.fax) { res.status(200).json({ ok: true }); return; }  // honeypot
  const a = {
    name: clean(b.name, 120), email: N.norm(clean(b.email, 200)), agency: clean(b.agency, 160),
    website: clean(b.website, 200).replace(/^https?:\/\//i, '').replace(/\/.*$/, ''),
    clients: clean(b.clients, 40), niche: clean(b.niche, 200), notes: clean(b.notes, 2000), ts: Date.now(),
  };
  if (!a.name || !a.agency) { res.status(400).json({ error: 'Please add your name and agency.' }); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(a.email)) { res.status(400).json({ error: 'Please enter a valid email.' }); return; }
  if (!/\.[a-z]{2,}$/i.test(a.website)) { res.status(400).json({ error: 'Please add your agency website.' }); return; }
  if (!process.env.UPSTASH_REDIS_REST_URL) { res.status(500).json({ error: 'Applications are not available right now. Email us instead.' }); return; }

  try {
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
    const hits = await N.upstash(['INCR', `agapply:ip:${ip}`]);
    if (hits.result === 1) await N.upstash(['EXPIRE', `agapply:ip:${ip}`, 3600]);
    if (hits.result > 5) { res.status(429).json({ error: 'Too many applications from here. Please try again later.' }); return; }
    await N.upstash(['LPUSH', 'agency:apps', JSON.stringify(a)]);
    await N.upstash(['LTRIM', 'agency:apps', 0, 499]);
  } catch (e) {
    console.error('agency-apply store failed', e.message);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
    return;
  }

  const notify = process.env.LEAD_NOTIFY_EMAIL;
  const rows = [['Name', a.name], ['Email', a.email], ['Agency', a.agency], ['Website', a.website], ['Local clients', a.clients], ['Industries', a.niche], ['First use', a.notes]]
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#54707C">${k}</td><td style="padding:4px 0">${esc(v)}</td></tr>`).join('');
  const sends = [];
  if (notify) {
    sends.push(N.sendEmail({ to: notify, subject: `Founding partner application: ${a.agency}`,
      html: `<div style="font-family:Inter,system-ui,sans-serif;font-size:14px"><p><strong>New founding partner application</strong></p><table>${rows}</table></div>`,
      text: `New founding partner application\n\n${a.name} <${a.email}>\n${a.agency} (${a.website})\nClients: ${a.clients}\nIndustries: ${a.niche}\n\n${a.notes}` }));
  }
  const addr = process.env.NURTURE_POSTAL_ADDRESS ? `RootPartners LLC, ${process.env.NURTURE_POSTAL_ADDRESS}` : 'RootPartners LLC';
  sends.push(N.sendEmail({ to: a.email, subject: 'Your Citro founding partner application',
    html: `<div style="font-family:Inter,system-ui,sans-serif;font-size:15px;color:#07202B;line-height:1.6;max-width:540px"><p>Hi ${esc(a.name.split(' ')[0])},</p><p>Thanks for applying to the Citro founding partner program for ${esc(a.agency)}. Eric will reply within one business day.</p><p>To get started faster, reply to this email with up to three prospects you're pitching this month (website and city), and we'll send you their AI visibility reports.</p><p>Citro</p><p style="font-size:12px;color:#7E959F">${esc(addr)}</p></div>`,
    text: `Hi ${a.name.split(' ')[0]},\n\nThanks for applying to the Citro founding partner program for ${a.agency}. Eric will reply within one business day.\n\nTo get started faster, reply to this email with up to three prospects you're pitching this month (website and city), and we'll send you their AI visibility reports.\n\nCitro\n${addr}` }));
  await Promise.all(sends).catch(() => {});
  res.status(200).json({ ok: true });
};
