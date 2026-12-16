// The email template. Claude writes the words; this file only wraps them in the site's design and fills in
// the numbers from the same data as the maaser tool, so an email never shows a number the agent guessed.
//   node agent/email.mjs --file /tmp/mail.json [--fixture FILE --now ISO]
// mail.json: { "route": "gentle|end|thanks", "subject": "...", "paragraphs": ["היי טליה,", "..."] }
// Prints JSON: { subject, body (plain text), htmlBody, logo: { path, sha256 } } for Gmail send_message.
// Built for Gmail: tables, inline styles, bgcolor, and colours that still read well in dark mode.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { maaserView } from './lib.mjs';

export const SITE = 'https://budget-ad361.web.app';
export const LOGO = fileURLToPath(new URL('./email/logo.png', import.meta.url));

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ils = n => '₪' + Math.round(n).toLocaleString('en-US');
const FONT = "Rubik,'Segoe UI',Arial,sans-serif";

// Progress bar: two table cells, because Gmail drops most CSS. bgcolor keeps it visible in dark mode.
function bar(share) {
  const p = Math.max(0, Math.min(100, Math.round(share * 100)));
  const cell = (w, c) => `<td width="${w}%" height="8" bgcolor="${c}" style="height:8px;background:${c};font-size:0;line-height:0;">&nbsp;</td>`;
  const cells = p >= 100 ? cell(100, '#25a96a') : p <= 0 ? cell(100, '#d9dcdf') : cell(p, '#25a96a') + cell(100 - p, '#d9dcdf');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" dir="rtl" style="margin-bottom:20px;border-radius:999px;overflow:hidden;"><tr>${cells}</tr></table>`;
}

/** Wrap the agent's words in the design. m is maaserView(); route is gentle | end | thanks. */
export function renderEmail({ route, subject, paragraphs }, m) {
  if (!['gentle', 'end', 'thanks'].includes(route)) throw new Error('route must be gentle, end or thanks');
  const paras = (paragraphs || []).map(p => String(p).trim()).filter(Boolean);
  if (!subject || !paras.length) throw new Error('subject and paragraphs are required');
  const thanks = route === 'thanks';
  const hero = thanks ? ils(m.owed) : ils(m.left);
  const caption = thanks ? `כל המעשר של ${m.year} נתרם` : `נשאר לתרום · ${m.daysToPeriodEnd} ימים לסוף השנה`;
  const share = thanks ? 1 : (m.shareGiven || 0);
  const cta = thanks ? ['לראות את התרומות', `${SITE}/#donate`] : ['לרשום תרומה', `${SITE}/#donate`];
  const html = `<!DOCTYPE html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light"></head><body style="margin:0;padding:0;background:#f3f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#f3f4f5" style="background:#f3f4f5;" dir="rtl"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="max-width:480px;background:#ffffff;border:1px solid #e3e4e6;border-radius:16px;font-family:${FONT};color:#0b0b10;" dir="rtl">
<tr><td style="padding:16px 22px;border-bottom:1px solid #e3e4e6;text-align:right;">
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="right"><tr>
<td width="32" style="width:32px;"><img src="cid:att0" width="32" height="32" alt="" style="display:block;border:0;border-radius:8px;"></td>
<td style="padding-right:10px;font-size:17px;font-weight:700;">כיס מסודר</td></tr></table></td></tr>
<tr><td style="padding:24px 22px 6px;text-align:right;">
<div style="font-size:14px;font-weight:bold;color:#25a96a;">מעשר ${m.year}</div>
<div style="font-size:40px;font-weight:700;line-height:1.1;margin:8px 0 6px;">${hero}</div>
<div style="color:#8b8d95;font-size:15px;margin-bottom:16px;">${esc(caption)}</div>
${bar(share)}
<p style="margin:0 0 20px;font-size:16px;line-height:1.6;">${paras.map(esc).join('<br>')}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:20px;"><tr><td align="center" bgcolor="#25a96a" style="background:#25a96a;border:2px solid #25a96a;border-radius:12px;">
<a href="${cta[1]}" style="display:block;padding:13px;color:#ffffff;text-decoration:none;font-size:16px;font-weight:bold;"><span style="color:#ffffff;">${cta[0]}</span></a></td></tr></table>
</td></tr>
<tr><td style="padding:14px 22px 20px;border-top:1px solid #e3e4e6;font-size:12px;color:#8b8d95;line-height:1.6;text-align:right;">נשלח מהסוכן של כיס מסודר, כי הדלקת תזכורות מעשר. <a href="${SITE}/#settings" style="color:#8b8d95;">לשנות או לעצור</a></td></tr>
</table></td></tr></table></body></html>`;
  const body = `${paras.join('\n')}\n\nאפשר לרשום תרומה באתר בעמוד ״תרומות״: ${SITE}/#donate\n\nהסוכן של כיס מסודר`;
  return { subject: String(subject).trim(), body, htmlBody: html };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
  if (!arg('--file')) { console.log('usage: node agent/email.mjs --file mail.json [--fixture FILE --now ISO]'); process.exit(2); }
  const mail = JSON.parse(readFileSync(arg('--file'), 'utf8'));
  let docs, now = new Date();
  if (arg('--fixture')) { const f = JSON.parse(readFileSync(arg('--fixture'), 'utf8')); docs = f.docs; now = new Date(arg('--now') || f.now); }
  else { const { connect, whichUser, readDocs } = await import('./fb.mjs'); const { db, auth } = connect(); const u = await whichUser(auth); docs = await readDocs(db, u.uid); }
  const out = renderEmail(mail, maaserView(docs, now));
  out.logo = { path: LOGO, sha256: createHash('sha256').update(readFileSync(LOGO)).digest('hex') };
  console.log(JSON.stringify(out, null, 2));
}
