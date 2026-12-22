// node worker/advisor.test.mjs  — checks the Worker without network (Google keys and Gemini are stubbed).
import assert from 'node:assert/strict';
import worker, { verifyToken } from './advisor.js';

const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64u = b => Buffer.from(b).toString('base64url');
const now = Math.floor(Date.now() / 1000);
async function token(over = {}) {
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' }));
  const p = b64u(JSON.stringify({ aud: 'budget-ad361', iss: 'https://securetoken.google.com/budget-ad361', sub: 'u1', iat: now, exp: now + 3600, ...over }));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, new TextEncoder().encode(h + '.' + p));
  return h + '.' + p + '.' + b64u(sig);
}
let hangFirst = false, failNet = false, geminiBody = null, rejectLevels = false, hang = false, tries = [], busy = 0, urls = [];
const fetchFn = async (url, init) => {
  if (url.includes('jwk')) return new Response(JSON.stringify({ keys: [jwk] }));
  geminiBody = JSON.parse(init.body); urls.push(url.split('/models/')[1].split(':')[0]);
  if (busy > 0) { busy--; return new Response('{}', { status: 503 }); }
  const t = geminiBody.generationConfig.thinkingConfig; tries.push(t ? JSON.stringify(t) : 'none');
  if (failNet) return Promise.reject(new TypeError('Network connection lost'));
  if (hangFirst && /flash-latest:/.test(url)) { return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted')))); }
  if (hang) return new Promise((_, rej) => init.signal.addEventListener('abort', () => rej(new Error('aborted'))));
  if (rejectLevels && t && t.thinkingLevel) return new Response('{}', { status: 400 });
  assert.equal(init.headers['x-goog-api-key'], 'KEY');
  return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'החודש חסכת ₪900.' }] } }] }));
};
const ORIGIN = 'https://budget-ad361.web.app';
const call = (tok, body, origin = ORIGIN, env = { GEMINI_KEY: 'KEY' }) => worker.fetch(new Request('https://w.example/', { method: 'POST', headers: { Origin: origin, Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env, {}, fetchFn);
const ask = { summary: { month: 'דצמבר' }, messages: [{ role: 'user', text: 'כמה חסכתי?' }] };

assert.equal(await verifyToken(await token(), fetchFn), 'u1');
assert.equal(await verifyToken(await token({ aud: 'other' }), fetchFn), null, 'wrong project');
assert.equal(await verifyToken(await token({ exp: now - 10 }), fetchFn), null, 'expired');
assert.equal(await verifyToken((await token()).slice(0, -4) + 'AAAA', fetchFn), null, 'bad signature');

let r = await call(await token(), ask);
assert.equal(r.status, 200); assert.equal((await r.json()).text, 'החודש חסכת ₪900.');
assert.match(geminiBody.systemInstruction.parts[0].text, /מעשר כספים הוא התחייבות חובה/);
assert.match(geminiBody.systemInstruction.parts[0].text, /"month":"דצמבר"/);
assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN);
assert.equal(geminiBody.generationConfig.maxOutputTokens, 300, 'default answer length');
await call(await token(), ask, ORIGIN, { GEMINI_KEY: 'KEY', MAX_OUTPUT_TOKENS: '300' });
assert.equal(geminiBody.generationConfig.maxOutputTokens, 300, 'answer length from variable');
await call(await token(), { summary: {}, messages: Array.from({ length: 30 }, (_, i) => ({ role: i % 2 ? 'model' : 'user', text: 'x'.repeat(5000) })).concat([{ role: 'user', text: 'q' }]) });
assert.equal(geminiBody.contents.length, 10, 'only the last 10 messages are sent');
assert.ok(geminiBody.contents.every(c => c.parts[0].text.length <= 1000), 'long messages are cut');

assert.equal((await call('nope', ask)).status, 401, 'no token');
assert.equal((await call(await token(), ask, 'https://evil.example')).status, 403, 'other site');
assert.equal((await call(await token(), ask, ORIGIN, { GEMINI_KEY: 'KEY', ALLOWED_UIDS: 'someone-else' })).status, 403, 'not allowed uid');
assert.equal((await call(await token(), ask, ORIGIN, { GEMINI_KEY: 'KEY', ALLOWED_UIDS: 'x, u1' })).status, 200, 'allowed uid');
assert.equal((await call(await token(), { summary: {}, messages: [] })).status, 400, 'no question');
assert.equal((await call(await token(), ask, ORIGIN, {})).status, 500, 'no key');
const opt = await worker.fetch(new Request('https://w.example/', { method: 'OPTIONS', headers: { Origin: ORIGIN } }), {}, {}, fetchFn);
assert.equal(opt.status, 204);
tries = []; await call(await token(), ask);
assert.deepEqual(tries, ['{"thinkingLevel":"minimal"}'], 'thinking is turned down on the first try');
tries = []; rejectLevels = true; r = await call(await token(), ask);
assert.equal(r.status, 200); assert.deepEqual(tries.at(-1), '{"thinkingBudget":0}', 'older models get thinkingBudget 0');
rejectLevels = false;
const realTimeout = AbortSignal.timeout; AbortSignal.timeout = () => { const c = new AbortController(); setTimeout(() => c.abort(), 50); return c.signal; };
hang = true; r = await call(await token(), ask); hang = false;
assert.equal(r.status, 504, 'a slow answer stops with a clear message');
urls = []; hangFirst = true; r = await call(await token(), ask); hangFirst = false; AbortSignal.timeout = realTimeout;
assert.equal(r.status, 200, 'a hung model is skipped for the lite one'); assert.deepEqual(urls, ['gemini-flash-latest', 'gemini-flash-lite-latest']);
failNet = true; r = await call(await token(), ask); failNet = false;
assert.equal(r.status, 502, 'a network error says so'); assert.match((await r.json()).error, /לא הצלחתי להגיע/);
urls = []; busy = 1; r = await call(await token(), ask);
assert.equal(r.status, 200, 'busy once, then answers'); assert.deepEqual(urls, ['gemini-flash-latest', 'gemini-flash-latest']);
urls = []; busy = 2; r = await call(await token(), ask);
assert.equal(r.status, 200, 'busy model -> lite model'); assert.equal(urls.at(-1), 'gemini-flash-lite-latest');
busy = 99; r = await call(await token(), ask); busy = 0;
assert.equal(r.status, 503); assert.match((await r.json()).error, /עמוס/);
console.log('worker tests passed');
