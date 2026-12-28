const { createHash } = require("node:crypto");
const { nameKey, matchingRegistrations } = require("./push-registrations");

const hubSendUrl = "https://awrc-hub.onrender.com/api/notifications/send";
const logbookUrl = "https://awrc-logbook.onrender.com/";

// Only new server-created alerts enter this queue. Historical alerts are not replayed.
function createNotificationDelivery(alert, now = Date.now()) {
  const duration = alert.type === "overdue" ? 10 * 60000 :
    ["signed_out", "signed_in"].includes(alert.type) ? 15 * 60000 : 60 * 60000;
  const names = new Map();
  for (const value of alert.recipients || []) {
    const name = String(value || "").trim().replace(/\s+/g, " ");
    if (name && !names.has(nameKey(name))) names.set(nameKey(name), name);
  }
  return {
    version: 1,
    expiresAt: now + duration,
    nextAttemptAt: now,
    recipients: [...names.values()].map(name => ({ name, status: "pending", attempts: 0 })),
  };
}

function notificationId(alert, name) {
  return createHash("sha256").update(JSON.stringify([alert.key || alert.id, nameKey(name)])).digest("hex");
}

// A provider can accept one device while rejecting another. A recipient is covered
// when at least one of their Hub devices is confirmed accepted; delivery is not receipt.
function hubOutcome(response, payload, name) {
  const requested = payload?.requestedRecipients;
  const missing = payload?.missingRecipients;
  const accepted = payload?.accepted;
  if (![200, 502].includes(response.status) || !Array.isArray(requested) ||
      requested.length !== 1 || nameKey(requested[0]) !== nameKey(name) ||
      !Array.isArray(missing) || typeof accepted !== "number" || !Number.isFinite(accepted)) return "unconfirmed";
  if (accepted >= 1 && !missing.some(value => nameKey(value) === nameKey(name))) return "accepted";
  if (accepted === 0 && missing.some(value => nameKey(value) === nameKey(name))) return "not-accepted";
  return "unconfirmed";
}

async function sendViaHub(alert, name, { fetchImpl, secret, ttl, now = Date.now() }) {
  if (!secret) return "unconfigured";
  try {
    const response = await fetchImpl(hubSendUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hub-Notify-Secret": secret },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        app: "logbook",
        notificationId: notificationId(alert, name),
        recipients: [name],
        title: String(alert.title || "Outing Logbook alert").slice(0, 100),
        body: String(alert.message || "Open Outing Logbook for details.").slice(0, 600),
        url: logbookUrl,
        tag: String(alert.key || alert.id).slice(0, 160),
        ttlSeconds: ttl,
        requireInteraction: Boolean(alert.requireInteraction),
      }),
    });
    return hubOutcome(response, await response.json().catch(() => null), name);
  } catch {
    return "unconfirmed";
  }
}

async function dispatchRecipient(alert, name, { fetchImpl = fetch, secret = "", sendLegacy, subscriptions = [], now = Date.now() }) {
  const ttl = Math.floor((alert.notificationDelivery.expiresAt - now) / 1000);
  if (ttl <= 0) return { name, status: "expired", hub: "not-attempted", legacyAccepted: 0, expired: [] };
  const hub = await sendViaHub(alert, name, { fetchImpl, secret, ttl, now });
  if (hub === "accepted") return { name, status: "hub-accepted", hub, legacyAccepted: 0, expired: [] };

  // Keep legacy endpoints as a migration/failure safety net. If the Hub request
  // timed out after provider acceptance, a backup may produce a duplicate alert;
  // the stable tag and Hub delivery ID limit duplication.
  const targets = matchingRegistrations(subscriptions, [name]);
  let legacyAccepted = 0;
  const expired = [];
  if (sendLegacy) await Promise.allSettled(targets.map(async item => {
    try {
      await sendLegacy(item.subscription, JSON.stringify({
        title: alert.title, message: String(alert.message || "").slice(0, 600), key: alert.key,
        tag: String(alert.key || alert.id).slice(0, 160), url: logbookUrl,
        requireInteraction: Boolean(alert.requireInteraction),
      }), { TTL: Math.max(1, Math.min(ttl, Math.floor((alert.notificationDelivery.expiresAt - Date.now()) / 1000))), urgency: "high", timeout: 10000 });
      legacyAccepted++;
    } catch (error) {
      if ([404, 410].includes(Number(error.statusCode))) expired.push({ endpoint: item.subscription.endpoint, updatedAt: item.updatedAt });
    }
  }));
  return { name, status: legacyAccepted ? "backup-accepted" : "pending", hub, legacyAccepted, expired };
}

module.exports = { createNotificationDelivery, dispatchRecipient, notificationId, hubOutcome };
