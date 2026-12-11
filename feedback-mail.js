// Best-effort copy of a committed feedback report. No caller identity, request or rate-limit data.
export async function mailFeedback(env, report) {
  try {
    if (!env?.RESEND_API_KEY) return;
    const {id, kind, source, version, message, tool, host, utc} = report;
    const body = [message, '', 'Source: ' + source, 'Version: ' + version, 'Kind: ' + kind,
      ...(tool ? ['Tool: ' + tool] : []), ...(host ? ['Host: ' + host] : []),
      'Report ID: ' + id, 'UTC: ' + utc].join('\n');
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {'Authorization': 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json',
        'Idempotency-Key': 'feedback-' + id},
      body: JSON.stringify({from: 'Rapier feedback <hello@rapier.website>', to: ['hello@rapier.website'],
        subject: kind + ' · ' + source + ' ' + version, text: body}),
      signal: AbortSignal.timeout(5000),
    });
  } catch (_) { /* Mail never decides the stored-report receipt. */ }
}

export function scheduleFeedbackMail(env, report, ctx) {
  try {
    if (!env?.RESEND_API_KEY || typeof ctx?.waitUntil !== 'function') return;
    ctx.waitUntil(Promise.resolve().then(() => mailFeedback(env, report)));
  } catch (_) { /* A scheduling failure must not change the receipt. */ }
}
