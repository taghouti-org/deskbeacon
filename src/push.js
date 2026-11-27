// Push notifications to phones (Web Push). The phone gives its subscription
// when it adds a task; this app then sends notifications straight to the
// browser's push service, which delivers them even if the page is closed.
const fs = require('fs');
const path = require('path');
const webpush = require('web-push');

// The endpoint comes from a visitor: only ever call real push services.
const PUSH_HOSTS = /(^|\.)(googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/;

function loadOrCreateKeys(dir) {
  const file = path.join(dir, 'push-key.json');
  try {
    const keys = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (keys.publicKey && keys.privateKey) return keys;
  } catch { /* first run */ }
  const keys = webpush.generateVAPIDKeys();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(keys), { mode: 0o600 });
  return keys;
}

function validSubscription(sub) {
  try {
    const url = new URL(sub.endpoint);
    return url.protocol === 'https:' && PUSH_HOSTS.test(url.hostname) &&
      typeof sub.keys.auth === 'string' && typeof sub.keys.p256dh === 'string';
  } catch {
    return false;
  }
}

class Push {
  constructor(dir, getSubject) {
    this.keys = loadOrCreateKeys(dir);
    this.getSubject = getSubject;
    this.publicKey = this.keys.publicKey;
  }

  // Resolves to 'sent', 'gone' (the phone unsubscribed: forget it) or 'failed'.
  async send(subscription, title, body, extra = {}) {
    if (!validSubscription(subscription)) return 'gone';
    try {
      await webpush.sendNotification(
        { endpoint: subscription.endpoint, keys: subscription.keys },
        JSON.stringify({ title, body: body || '', tag: 'queue-' + title, ...extra }),
        {
          vapidDetails: { subject: this.getSubject(), publicKey: this.keys.publicKey, privateKey: this.keys.privateKey },
          TTL: 3600,
          urgency: 'high',
          timeout: 10000,
        }
      );
      return 'sent';
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) return 'gone';
      console.error('Push failed:', err.statusCode || '', err.body || err.message);
      return 'failed';
    }
  }
}

module.exports = { Push, validSubscription };
