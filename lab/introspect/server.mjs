// Fake OAuth2 token introspection (RFC 7662) for the lab Dovecot: no real provider is ever asked.
// A token `good:<user>:<anything>` is active for <user>; every other token is inactive, which Dovecot
// answers with the same AUTHENTICATIONFAILED an expired Gmail or Microsoft token gets.
import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 8080);

function verdict(token) {
  const m = /^good:([^:]+):/.exec(token ?? '');
  return m ? { active: 'true', username: m[1] } : { active: 'false' };
}

function tokenOf(req, body) {
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.authorization ?? '');
  if (bearer) return bearer[1].trim();
  return new URLSearchParams(body).get('token');
}

createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
  });
  req.on('end', () => {
    if (req.url === '/health') {
      res.writeHead(200).end('ok');
      return;
    }
    const answer = verdict(tokenOf(req, body));
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
  });
}).listen(port, '0.0.0.0');
