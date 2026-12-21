// The email a phone sign-up sends: the way to the download, opened on a
// computer, and which sign-in to use there, which is what brings the personal
// URL held for them. Sent once when they sign up and again only when asked.
const PROVIDER = { google: 'Google', microsoft: 'Microsoft' };
const safe = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

function signupEmail({ hostname, email, provider, baseUrl }) {
  const link = baseUrl + '/#ways', account = `${PROVIDER[provider]} account (${email})`;
  const lines = {
    yours: ['Your personal URL is ', hostname, '.'],
    how: 'Open this email on your computer to download Closedhand.',
    same: `During setup, sign in with the same ${account} and your personal URL is there for you.`,
    not: "If you didn't sign up for Closedhand, you can ignore this email.",
  };
  const p = (html, style = '') => `<p style="margin:0 0 16px;${style}">${html}</p>`;
  return {
    subject: 'Download Closedhand on your computer',
    text: [lines.yours.join(''), `${lines.how}\n${link}`, lines.same, lines.not].join('\n\n') + '\n',
    html: `<!doctype html><html><body style="margin:0;padding:32px 20px;font:16px/1.6 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1a17;background:#fffdf8"><div style="max-width:480px;margin:0 auto">`
      + p(`${lines.yours[0]}<strong>${safe(hostname)}</strong>.`) + p(safe(lines.how))
      + p(`<a href="${safe(link)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#1c1a17;color:#fffdf8;text-decoration:none;font-weight:600">Download Closedhand</a>`)
      + p(safe(lines.same)) + p(safe(lines.not), 'font-size:13px;color:#77716a') + '</div></body></html>',
  };
}

module.exports = { signupEmail };
