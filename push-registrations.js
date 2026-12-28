const { randomUUID } = require("node:crypto");
const nameKey = name => String(name || "").trim().replace(/\s+/g, " ").toLowerCase();

function saveRegistration(subscriptions, userName, subscription, restoreOnly = false) {
  const existing = subscriptions.find(item => item.subscription?.endpoint === subscription.endpoint);
  if (restoreOnly && existing && nameKey(existing.userName) !== nameKey(userName)) return null;
  const timestamp = new Date().toISOString();
  return [...subscriptions.filter(item => item.subscription?.endpoint !== subscription.endpoint),
    { id: existing?.id || randomUUID(), userName: String(userName).trim().replace(/\s+/g, " "), subscription,
      createdAt: existing?.createdAt || timestamp, updatedAt: timestamp }];
}

function matchingRegistrations(subscriptions, recipients) {
  const names = new Set(recipients.filter(Boolean).map(nameKey));
  return [...new Map(subscriptions.filter(item => item.subscription?.endpoint && names.has(nameKey(item.userName)))
    .map(item => [item.subscription.endpoint, item])).values()];
}

module.exports = { nameKey, saveRegistration, matchingRegistrations };
