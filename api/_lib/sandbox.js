// Keeps preview and development builds away from live side effects.
// Vercel sets VERCEL_ENV to 'production', 'preview' or 'development'.
// Outside production:
//  - Email sent through Resend goes only to SANDBOX_EMAIL_TO (if set), with a
//    [SANDBOX] subject prefix; otherwise it is dropped and logged.
//  - Calls to Stripe with a live secret key are refused.
// Production is untouched: this module does nothing there.
const https = require('https');
const { EventEmitter } = require('events');
const { Readable } = require('stream');

const ENV = process.env.VERCEL_ENV || 'development';
const isProd = ENV === 'production';

function fakeResponse(cb, status, body) {
  const req = new EventEmitter();
  req.write = () => true;
  req.setTimeout = () => req;
  req.destroy = () => {};
  req.end = () => {
    setImmediate(() => {
      const res = Readable.from([Buffer.from(body)]);
      res.statusCode = status;
      res.headers = { 'content-type': 'application/json' };
      if (cb) cb(res);
      req.emit('response', res);
    });
  };
  return req;
}

if (!isProd && !https.request.__citroSandbox) {
  const original = https.request;
  const wrapped = function (opts, cb) {
    const o = typeof opts === 'string' ? new URL(opts) : (opts || {});
    const host = o.hostname || o.host || '';
    if (host === 'api.stripe.com') {
      const auth = String((o.headers && (o.headers.Authorization || o.headers.authorization)) || '');
      if (/sk_live_|rk_live_/.test(auth) || /^sk_live_/.test(process.env.STRIPE_SECRET_KEY || '')) {
        console.error('[sandbox] blocked a live Stripe call outside production');
        return fakeResponse(cb, 403, JSON.stringify({ error: { message: 'Live Stripe keys are blocked outside production.' } }));
      }
    }
    if (host === 'api.resend.com') {
      const to = process.env.SANDBOX_EMAIL_TO;
      const req = to ? original.call(https, opts, cb) : fakeResponse(cb, 200, JSON.stringify({ id: 'sandbox-dropped' }));
      const write = req.write.bind(req);
      const chunks = [];
      req.write = (c) => { chunks.push(Buffer.from(c)); return true; };
      const end = req.end.bind(req);
      req.end = (c) => {
        if (c) chunks.push(Buffer.from(c));
        let payload = Buffer.concat(chunks).toString();
        try {
          const p = JSON.parse(payload);
          console.log('[sandbox] email', to ? 'redirected to ' + to : 'dropped', '| was to:', JSON.stringify(p.to), '|', p.subject);
          if (to) { p.to = [to]; delete p.cc; delete p.bcc; p.subject = '[SANDBOX] ' + (p.subject || ''); payload = JSON.stringify(p); }
        } catch {}
        if (to && req.setHeader) { try { req.setHeader('Content-Length', Buffer.byteLength(payload)); } catch {} }
        if (to) write(payload);
        return end();
      };
      return req;
    }
    return original.call(https, opts, cb);
  };
  wrapped.__citroSandbox = true;
  https.request = wrapped;
}

module.exports = { ENV, isProd };
