const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createNotificationDelivery, dispatchRecipient, notificationId } = require('../notification-routing');
const now = Date.now();
const makeAlert = (type = "overdue") => {
  const alert = { id: "id", key: "outing-alert-1", type, title: "Boat overdue", message: "Boat due back", recipients: ["Person A", " person   a ", "Person B"], requireInteraction: true };
  alert.notificationDelivery = createNotificationDelivery(alert, now);
  return alert;
};
const subscriptions = [
  {userName:"Person A", subscription:{ endpoint:"https://push.example/a1" }, updatedAt:"1"},
  {userName:"Person A", subscription:{ endpoint:"https://push.example/a2" }, updatedAt:"2"},
  {userName:"Person B", subscription:{ endpoint:"https://push.example/b" }, updatedAt:"3"},
];
const response = (status, accepted, missing) => Response.json({ app:"logbook", requestedRecipients:["Person A"], accepted, missingRecipients:missing }, {status});

test("new alerts have per-recipient queue state, stable IDs and expiry", () => {
  const alert = makeAlert();
  assert.equal(alert.notificationDelivery.recipients.length,2);
  assert.equal(alert.notificationDelivery.expiresAt,now+10*60000);
  assert.equal(notificationId(alert,"Person A"),notificationId(alert," person  a "));
  assert.notEqual(notificationId(alert,"Person A"),notificationId(alert,"Person B"));
  assert.equal(createNotificationDelivery({...alert,type:"damage"},now).expiresAt,now+3600000);
});

test("Hub is primary and successful recipient coverage does not double-send to legacy devices", async () => {
  const alert = makeAlert();
  for (const status of [200,502]) {
    const result = await dispatchRecipient(alert,"Person A",{
      now,secret:"test-secret",subscriptions,
      fetchImpl:async(url,options)=>{
        assert.equal(url,"https://awrc-hub.onrender.com/api/notifications/send");
        assert.equal(options.headers["X-Hub-Notify-Secret"],"test-secret");
        const body=JSON.parse(options.body);
        assert.deepEqual(body.recipients,["Person A"]);
        assert.equal(body.app,"logbook");
        assert.equal(body.notificationId,notificationId(alert,"Person A"));
        assert.equal(body.url,"https://awrc-logbook.onrender.com/");
        assert.equal(body.ttlSeconds,600);
        return response(status,1,[]);
      },
      sendLegacy:async()=>assert.fail("already accepted; backup should not send")
    });
    assert.equal(result.status,"hub-accepted");
  }
});

test("missing Hub recipients fall back only to their own previous Logbook subscriptions", async () => {
  const endpoints=[];
  const result=await dispatchRecipient(makeAlert(),"Person A",{
    now,secret:"test-secret",subscriptions,
    fetchImpl:async()=>response(502,0,["Person A"]),
    sendLegacy:async(subscription,payload)=>{
      endpoints.push(subscription.endpoint);
      assert.equal(JSON.parse(payload).title,"Boat overdue");
      if(subscription.endpoint.endsWith("a2"))throw Object.assign(Error("expired"),{statusCode:410});
    }
  });
  assert.deepEqual(endpoints.sort(),["https://push.example/a1","https://push.example/a2"]);
  assert.equal(result.status,"backup-accepted");
  assert.deepEqual(result.expired,[{endpoint:"https://push.example/a2",updatedAt:"2"}]);
});

test("timeouts and unavailable legacy remain pending for retry, using the same ID", async () => {
  const ids=[];
  const alert=makeAlert();
  const options={now,secret:"test-secret",subscriptions:[],fetchImpl:async(_url,opts)=>{ids.push(JSON.parse(opts.body).notificationId);throw Error("timeout");}};
  for(let i=0;i<2;i++)assert.equal((await dispatchRecipient(alert,"Person A",options)).status,"pending");
  assert.equal(ids[0],ids[1]);
  assert.equal((await dispatchRecipient(alert,"Person A",{...options,now:now+600000})).status,"expired");
  assert.equal(ids.length,2);
});
